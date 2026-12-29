import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface TokenStore {
  load(): Promise<string | undefined>;
  save(refreshToken: string): Promise<void>;
  clear(): Promise<void>;
}

export function defaultTokenPath(env: Record<string, string | undefined> = Bun.env): string {
  return env["MTGA_MCP_HOME"]
    ? join(env["MTGA_MCP_HOME"], "session.json")
    : join(homedir(), ".mtga-mcp", "session.json");
}

/**
 * Keeps only the refresh token. The file is created owner-only (on POSIX; Windows uses the
 * profile folder ACL) and replaced atomically, so a crash never leaves a half-written token.
 */
export function fileTokenStore(path: string = defaultTokenPath()): TokenStore {
  return {
    async load() {
      const file = Bun.file(path);
      if (!(await file.exists())) return undefined;
      const data: unknown = await file.json();
      if (typeof data === "object" && data !== null && "refreshToken" in data) {
        const { refreshToken } = data;
        if (typeof refreshToken === "string") return refreshToken;
      }
      return undefined;
    },
    async save(refreshToken) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify({ refreshToken }), { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, path);
    },
    async clear() {
      await rm(path, { force: true });
    },
  };
}
