import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultTokenPath, fileTokenStore } from "../../src/auth/token-store";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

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

  test("honors MTGA_MCP_HOME", () => {
    expect(defaultTokenPath({ MTGA_MCP_HOME: "/x" })).toBe(join("/x", "session.json"));
  });
});
