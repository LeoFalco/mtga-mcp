import { afterEach, describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OAuthTokens } from "../../src/auth/oauth";
import { defaultTokenPath, fileTokenStore, type ReplaceOps } from "../../src/auth/token-store";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mtga-mcp-"));
  dirs.push(dir);
  return dir;
}

const busy = () => Object.assign(new Error("busy"), { code: "EPERM" });

describe("fileTokenStore", () => {
  test("saves, loads and clears the refresh token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mtga-mcp-"));
    dirs.push(dir);
    const store = fileTokenStore(join(dir, "nested", "session.json"));
    expect(await store.load()).toBeUndefined();
    await store.save("r1");
    expect(await store.load()).toBe("r1");
    await store.clear();
    expect(await store.load()).toBeUndefined();
  });

  test("rotate exchanges and saves the token, one process at a time", async () => {
    const path = join(await tempDir(), "session.json");
    await fileTokenStore(path).save("r1");
    const seen: string[] = [];
    const refresh = async (token: string): Promise<OAuthTokens> => {
      seen.push(token);
      await Bun.sleep(10);
      return { accessToken: `jwt-${token}`, refreshToken: `${token}+` };
    };
    // Two stores on one file stand in for two server processes.
    const lock = { retryMs: 2 };
    const [a, b] = await Promise.all([
      fileTokenStore(path, { lock }).rotate(refresh),
      fileTokenStore(path, { lock }).rotate(refresh),
    ]);
    expect(seen).toEqual(["r1", "r1+"]);
    expect([a?.refreshToken, b?.refreshToken].sort()).toEqual(["r1+", "r1++"]);
    expect(await fileTokenStore(path).load()).toBe("r1++");
  });

  test("rotate resolves undefined when nobody is logged in", async () => {
    const path = join(await tempDir(), "session.json");
    let called = false;
    const tokens = await fileTokenStore(path).rotate(async () => {
      called = true;
      return { accessToken: "a", refreshToken: "r" };
    });
    expect(tokens).toBeUndefined();
    expect(called).toBe(false);
  });

  test("retries a busy rename", async () => {
    const dir = await tempDir();
    const path = join(dir, "session.json");
    let failures = 2;
    const ops: ReplaceOps = {
      rename: async (from, to) => {
        if (failures-- > 0) throw busy();
        await rename(from, to);
      },
      copyFile: async () => {
        throw new Error("copy should not run");
      },
    };
    await fileTokenStore(path, { ops }).save("r1");
    expect(await fileTokenStore(path).load()).toBe("r1");
    expect(await readdir(dir)).toEqual(["session.json"]);
  });

  test("copies over the file when the rename stays busy", async () => {
    const dir = await tempDir();
    const path = join(dir, "session.json");
    const ops: ReplaceOps = {
      rename: async () => {
        throw busy();
      },
      copyFile,
    };
    await fileTokenStore(path, { ops }).save("r1");
    expect(await fileTokenStore(path).load()).toBe("r1");
    expect(await readdir(dir)).toEqual(["session.json"]);
  });

  test("keeps the rotated token when the file cannot be replaced", async () => {
    const path = join(await tempDir(), "session.json");
    await fileTokenStore(path).save("r1");
    const ops: ReplaceOps = {
      rename: async () => {
        throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      },
      copyFile,
    };
    const tokens = await fileTokenStore(path, { ops }).rotate(async () => ({
      accessToken: "a",
      refreshToken: "r2",
    }));
    expect(tokens?.refreshToken).toBe("r2");
    // The recovery copy wins over the spent token, and the next save cleans it up.
    expect(await fileTokenStore(path).load()).toBe("r2");
    await fileTokenStore(path).save("r3");
    expect(await readdir(dirname(path))).toEqual(["session.json"]);
  });

  test("a stale leftover never outranks a newer main file", async () => {
    const path = join(await tempDir(), "session.json");
    await writeFile(`${path}.100.tmp`, JSON.stringify({ refreshToken: "r2", seq: 2 }));
    await writeFile(path, JSON.stringify({ refreshToken: "r3", seq: 3 }));
    expect(await fileTokenStore(path).load()).toBe("r3");
  });

  test("reads files saved before sequence numbers", async () => {
    const path = join(await tempDir(), "session.json");
    await writeFile(path, JSON.stringify({ refreshToken: "old" }));
    expect(await fileTokenStore(path).load()).toBe("old");
    await fileTokenStore(path).save("new");
    expect(await fileTokenStore(path).load()).toBe("new");
  });

  test("reports a session file it cannot read instead of asking for a login", async () => {
    const path = join(await tempDir(), "session.json");
    await mkdir(path);
    await expect(
      fileTokenStore(path).rotate(async () => ({ accessToken: "a", refreshToken: "r" })),
    ).rejects.toThrow();
  });

  test("ignores a half-written session file", async () => {
    const path = join(await tempDir(), "session.json");
    await writeFile(path, '{"refreshTok');
    expect(await fileTokenStore(path).load()).toBeUndefined();
  });

  test("honors MTGA_MCP_HOME", () => {
    expect(defaultTokenPath({ MTGA_MCP_HOME: "/x" })).toBe(join("/x", "session.json"));
  });
});
