import { chmod, copyFile, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { errorCode, type LockOptions, withFileLock } from "./file-lock";
import type { OAuthTokens } from "./oauth";

export interface TokenStore {
  load(): Promise<string | undefined>;
  save(refreshToken: string): Promise<void>;
  /**
   * Loads the refresh token, exchanges it and saves the rotated one as one step, so two
   * processes never spend the same token. Resolves undefined when nobody is logged in.
   */
  rotate(refresh: (refreshToken: string) => Promise<OAuthTokens>): Promise<OAuthTokens | undefined>;
  clear(): Promise<void>;
}

export function defaultTokenPath(env: Record<string, string | undefined> = Bun.env): string {
  return env["MTGA_MCP_HOME"]
    ? join(env["MTGA_MCP_HOME"], "session.json")
    : join(homedir(), ".mtga-mcp", "session.json");
}

/** File operations the store uses to replace the token file; tests swap them. */
export interface ReplaceOps {
  rename(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
}

export interface FileTokenStoreOptions {
  readonly ops?: ReplaceOps;
  readonly lock?: LockOptions;
}

/** Windows answers these while an antivirus or another process holds the target open. */
const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_ATTEMPTS = 5;

/**
 * Keeps only the refresh token. The file is created owner-only (on POSIX; Windows uses the
 * profile folder ACL) and replaced atomically. Writes and rotations hold `<path>.lock` so
 * processes on the same machine take turns.
 *
 * A write that fails part way leaves its temporary file (`<path>.<pid>.tmp`) in place, and
 * load() reads the newest readable copy, so a rotated token is never lost: the old one is
 * already spent on the server.
 */
export function fileTokenStore(
  path: string = defaultTokenPath(),
  options: FileTokenStoreOptions = {},
): TokenStore {
  const ops = options.ops ?? { rename, copyFile };
  const locked = <T>(task: () => Promise<T>) => withFileLock(`${path}.lock`, task, options.lock);
  const dir = dirname(path);
  const tempPattern = new RegExp(`^${escapeRegExp(basename(path))}\\.\\d+\\.tmp$`);

  const leftovers = async () => {
    try {
      return (await readdir(dir))
        .filter((name) => tempPattern.test(name))
        .map((name) => join(dir, name));
    } catch {
      return [];
    }
  };

  const load = async () => {
    // A leftover only exists when a write failed after the token was rotated (a successful
    // write removes them all), so it is newer than the main file.
    const recovered = (await Promise.all((await leftovers()).map(readCopy)))
      .filter((copy) => copy !== undefined)
      .sort((x, y) => y.mtime - x.mtime)[0];
    return recovered?.refreshToken ?? (await readCopy(path))?.refreshToken;
  };

  const write = async (refreshToken: string) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ refreshToken }), { mode: 0o600 });
    await chmod(temp, 0o600);
    await replace(ops, temp, path);
    // Saved: older leftovers can go. Nobody else writes while we hold the lock.
    await Promise.all((await leftovers()).map((file) => rm(file, { force: true })));
  };

  return {
    load,
    save: (refreshToken) => locked(() => write(refreshToken)),
    rotate: (refresh) =>
      locked(async () => {
        const stored = await load();
        if (!stored) return undefined;
        const tokens = await refresh(stored);
        try {
          await write(tokens.refreshToken);
        } catch {
          // The temporary copy stays on disk and the next load picks it up.
          console.error("mtga-mcp: could not replace the session file; kept a recovery copy.");
        }
        return tokens;
      }),
    clear: () =>
      locked(async () => {
        await Promise.all([path, ...(await leftovers())].map((file) => rm(file, { force: true })));
      }),
  };
}

/** One saved copy; a missing, unreadable or half-written file counts as no copy. */
async function readCopy(
  file: string,
): Promise<{ refreshToken: string; mtime: number } | undefined> {
  try {
    const [info, data] = await Promise.all([stat(file), Bun.file(file).json() as Promise<unknown>]);
    if (typeof data === "object" && data !== null && "refreshToken" in data) {
      const { refreshToken } = data;
      if (typeof refreshToken === "string") return { refreshToken, mtime: info.mtimeMs };
    }
  } catch {
    // Fall through.
  }
  return undefined;
}

/**
 * Renames `temp` over `path`, retrying while Windows reports the target busy. As a last
 * resort it copies over the target; if the copy is cut short, `temp` is still there and
 * load() prefers the newest readable copy.
 */
async function replace(ops: ReplaceOps, temp: string, path: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await ops.rename(temp, path);
      return;
    } catch (error) {
      if (!RETRYABLE.has(errorCode(error) ?? "")) throw error;
      if (attempt >= RENAME_ATTEMPTS) break;
      await Bun.sleep(attempt * 50);
    }
  }
  await ops.copyFile(temp, path);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
