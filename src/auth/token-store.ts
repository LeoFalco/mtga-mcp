import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
 * Every saved copy carries a sequence number. A write whose final replace fails leaves its
 * complete temporary file (`<path>.<pid>.tmp`) behind, and load() reads the copy with the
 * highest number, so a rotated token is not lost: the old one is already spent on the server.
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

  const latest = async (tolerant = false) => {
    const read = tolerant ? (file: string) => readCopy(file).catch(() => undefined) : readCopy;
    const copies = await Promise.all([path, ...(await leftovers())].map(read));
    return copies.filter((copy) => copy !== undefined).sort((x, y) => y.seq - x.seq)[0];
  };

  /** Writes the complete temporary copy; a failure here means nothing new is on disk. */
  const stage = async (refreshToken: string) => {
    // An unreadable copy must not block a write, or `bun run login` could never fix it.
    const seq = ((await latest(true))?.seq ?? 0) + 1;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ refreshToken, seq }), { mode: 0o600 });
    await chmod(temp, 0o600);
    return temp;
  };

  /** Moves the staged copy into place, then drops leftovers on a best-effort basis. */
  const commit = async (temp: string) => {
    await replace(ops, temp, path);
    await Promise.all((await leftovers()).map((file) => rm(file, { force: true }).catch(() => {})));
  };

  return {
    load: async () => (await latest())?.refreshToken,
    save: (refreshToken) => locked(async () => commit(await stage(refreshToken))),
    rotate: (refresh) =>
      locked(async () => {
        const stored = (await latest())?.refreshToken;
        if (!stored) return undefined;
        const tokens = await refresh(stored);
        let temp: string;
        try {
          temp = await stage(tokens.refreshToken);
        } catch (error) {
          throw new Error("Could not save the new Wizards session; run: bun run login", {
            cause: error,
          });
        }
        try {
          await commit(temp);
        } catch {
          // The complete temporary copy stays on disk and has the highest sequence number.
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

/**
 * One saved copy. A missing or half-written file counts as no copy (files from before
 * sequence numbers count as 0); any other error, such as a file held by an antivirus, is
 * thrown so the caller sees the real cause instead of "not logged in".
 */
async function readCopy(file: string): Promise<{ refreshToken: string; seq: number } | undefined> {
  let data: unknown;
  for (let attempt = 1; ; attempt++) {
    try {
      data = JSON.parse(await readFile(file, "utf8"));
      break;
    } catch (error) {
      if (errorCode(error) === "ENOENT" || error instanceof SyntaxError) return undefined;
      // Busy for a moment (antivirus, a rename in progress): try again before giving up.
      if (!RETRYABLE.has(errorCode(error) ?? "") || attempt >= RENAME_ATTEMPTS) throw error;
      await Bun.sleep(attempt * 50);
    }
  }
  if (typeof data !== "object" || data === null) return undefined;
  const { refreshToken, seq } = data as { refreshToken?: unknown; seq?: unknown };
  if (typeof refreshToken !== "string") return undefined;
  return { refreshToken, seq: typeof seq === "number" ? seq : 0 };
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
