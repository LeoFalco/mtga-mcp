import { chmod, mkdir, rm } from "node:fs/promises";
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

/** Keeps only the refresh token, in a file readable by the current user. */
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
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, JSON.stringify({ refreshToken }));
      await chmod(path, 0o600);
    },
    async clear() {
      await rm(path, { force: true });
    },
  };
}
