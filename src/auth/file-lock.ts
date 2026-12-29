import {
  type FileHandle,
  mkdir,
  open,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";

export class LockTimeoutError extends Error {
  override readonly name = "LockTimeoutError";
}

export interface LockOptions {
  /**
   * A lock older than this was left by a process that died, and is taken over. Keep it well
   * above the longest task: the token refresh has its own, shorter timeout.
   */
  readonly staleMs?: number;
  /** How long to wait for another process; longer than staleMs, so a dead holder is outwaited. */
  readonly timeoutMs?: number;
  readonly retryMs?: number;
}

const STALE_MS = 30_000;
/** The takeover guard is held for a few milliseconds only. */
const GUARD_STALE_MS = 2_000;

/** Windows answers these while a file is being deleted or is open in another process. */
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Runs `task` while holding `lockPath`, a file created exclusively, so processes on the
 * same machine take turns. The file holds a unique owner id; it is removed when the task
 * ends, even when it fails, and only if it still belongs to this run.
 */
export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const owner = `${process.pid}:${crypto.randomUUID()}`;
  await acquire(lockPath, owner, options);
  // Keep the lock fresh while the task runs, so a slow holder is never taken for a dead one.
  const staleMs = options.staleMs ?? STALE_MS;
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(lockPath, now, now).catch(() => {});
  }, staleMs / 3);
  try {
    return await task();
  } finally {
    clearInterval(heartbeat);
    await release(lockPath, owner);
  }
}

async function acquire(lockPath: string, owner: string, options: LockOptions): Promise<void> {
  const staleMs = options.staleMs ?? STALE_MS;
  const deadline = Date.now() + (options.timeoutMs ?? 40_000);
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  for (;;) {
    let failure: unknown;
    try {
      await writeFile(lockPath, owner, { flag: "wx", mode: 0o600 });
      return;
    } catch (error) {
      const code = errorCode(error) ?? "";
      if (code !== "EEXIST" && !BUSY.has(code)) throw error;
      failure = error;
    }
    const held = await inspect(lockPath);
    // Retry at once only when the holder just released it. A busy error with no lock file
    // (delete pending, or no permission) waits like any other attempt.
    const exists = errorCode(failure) === "EEXIST";
    if (held === "gone" && exists) continue;
    if (
      held &&
      held !== "gone" &&
      Date.now() - held.mtime > staleMs &&
      (await takeOver(lockPath, held.owner))
    ) {
      continue;
    }
    if (Date.now() >= deadline) {
      // No lock to wait for: the error is real (for example no permission on the folder).
      if (held === "gone" && !exists) throw failure;
      throw new LockTimeoutError(
        "Another mtga-mcp process is using the saved session. Try again in a moment.",
      );
    }
    await Bun.sleep(options.retryMs ?? 100);
  }
}

/** The current holder, "gone" when the lock was just released, undefined when unreadable. */
async function inspect(
  lockPath: string,
): Promise<{ owner: string; mtime: number } | "gone" | undefined> {
  // One handle for both, so the age and the owner come from the same file.
  let handle: FileHandle;
  try {
    handle = await open(lockPath, "r");
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "gone" : undefined;
  }
  try {
    const info = await handle.stat();
    return { owner: await handle.readFile("utf8"), mtime: info.mtimeMs };
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/**
 * Removes a stale lock. A short guard file, created exclusively like the lock itself, makes
 * sure only one waiter does it; that waiter checks the holder again first, so a lock that a
 * new process took in the meantime is left alone. (A rename is no guard on Windows: two
 * processes can both rename the same file.)
 */
async function takeOver(lockPath: string, staleOwner: string): Promise<boolean> {
  const guard = `${lockPath}.takeover`;
  try {
    await writeFile(guard, "", { flag: "wx", mode: 0o600 });
  } catch {
    // A waiter that died while holding the guard leaves it behind; clear it once it is old.
    const info = await stat(guard).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > GUARD_STALE_MS) await rm(guard, { force: true });
    return false;
  }
  try {
    const held = await inspect(lockPath);
    if (held === "gone") return true;
    if (held?.owner !== staleOwner) return false;
    await rm(lockPath, { force: true });
    return true;
  } finally {
    await rm(guard, { force: true });
  }
}

/**
 * Removes the lock if this run still owns it. Reading the owner and removing are two steps;
 * a lock taken over in between could be removed. That needs this run to have been judged
 * stale first, which the heartbeat prevents short of a long freeze.
 */
async function release(lockPath: string, owner: string): Promise<void> {
  try {
    if ((await readFile(lockPath, "utf8")) === owner) await rm(lockPath, { force: true });
  } catch {
    // Already gone, or taken over after this run was judged stale.
  }
}

export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}
