import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export class LockTimeoutError extends Error {
  override readonly name = "LockTimeoutError";
}

export interface LockOptions {
  /** A lock older than this is left over from a process that died, and is removed. */
  readonly staleMs?: number;
  /** How long to wait for another process before giving up. */
  readonly timeoutMs?: number;
  readonly retryMs?: number;
}

/**
 * Runs `task` while holding `lockPath`, a file created exclusively, so processes on the
 * same machine take turns. The lock is removed when the task ends, even when it fails.
 */
export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const staleMs = options.staleMs ?? 60_000;
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      await writeFile(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    if (await isStale(lockPath, staleMs)) {
      await rm(lockPath, { force: true });
      continue;
    }
    if (Date.now() >= deadline) {
      throw new LockTimeoutError(
        "Another mtga-mcp process is using the saved session. Try again in a moment.",
      );
    }
    await Bun.sleep(options.retryMs ?? 100);
  }
  try {
    return await task();
  } finally {
    await rm(lockPath, { force: true });
  }
}

async function isStale(lockPath: string, staleMs: number): Promise<boolean> {
  try {
    return Date.now() - (await stat(lockPath)).mtimeMs > staleMs;
  } catch {
    // Released between our attempt and stat: try again at once.
    return true;
  }
}

export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}
