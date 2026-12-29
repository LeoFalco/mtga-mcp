import { chmod, copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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
 * profile folder ACL) and replaced atomically, so a crash never leaves a half-written token.
 * Writes and rotations hold `<path>.lock` so processes on the same machine take turns.
 */
export function fileTokenStore(
  path: string = defaultTokenPath(),
  options: FileTokenStoreOptions = {},
): TokenStore {
  const ops = options.ops ?? { rename, copyFile };
  const locked = <T>(task: () => Promise<T>) => withFileLock(`${path}.lock`, task, options.lock);

  const load = async () => {
    const file = Bun.file(path);
    if (!(await file.exists())) return undefined;
    const data: unknown = await file.json();
    if (typeof data === "object" && data !== null && "refreshToken" in data) {
      const { refreshToken } = data;
      if (typeof refreshToken === "string") return refreshToken;
    }
    return undefined;
  };

  const write = async (refreshToken: string) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ refreshToken }), { mode: 0o600 });
    await chmod(temp, 0o600);
    try {
      await replace(ops, temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  };

  return {
    load,
    save: (refreshToken) => locked(() => write(refreshToken)),
    rotate: (refresh) =>
      locked(async () => {
        const stored = await load();
        if (!stored) return undefined;
        const tokens = await refresh(stored);
        await write(tokens.refreshToken);
        return tokens;
      }),
    clear: () => locked(() => rm(path, { force: true })),
  };
}

/**
 * Renames `temp` over `path`, retrying while Windows reports the target busy. As a last
 * resort it copies over the target: the old token is already spent on the server, so a
 * non-atomic write is better than losing the new one.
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
