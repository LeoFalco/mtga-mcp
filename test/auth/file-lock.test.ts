import { afterEach, expect, test } from "bun:test";
import { exists, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LockTimeoutError, withFileLock } from "../../src/auth/file-lock";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function lockPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mtga-lock-"));
  dirs.push(dir);
  return join(dir, "session.json.lock");
}

test("runs tasks one at a time and releases the lock", async () => {
  const path = await lockPath();
  const order: string[] = [];
  const task = (name: string) => async () => {
    order.push(`${name} start`);
    await Bun.sleep(20);
    order.push(`${name} end`);
  };
  await Promise.all([
    withFileLock(path, task("a"), { retryMs: 5 }),
    withFileLock(path, task("b"), { retryMs: 5 }),
  ]);
  expect(order).toEqual(["a start", "a end", "b start", "b end"]);
  expect(await exists(path)).toBe(false);
});

test("releases the lock when the task fails", async () => {
  const path = await lockPath();
  await expect(
    withFileLock(path, async () => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
  expect(await exists(path)).toBe(false);
});

test("removes a stale lock left by a dead process", async () => {
  const path = await lockPath();
  await writeFile(path, "123");
  const old = new Date(Date.now() - 120_000);
  await utimes(path, old, old);
  expect(await withFileLock(path, async () => "ran", { staleMs: 60_000 })).toBe("ran");
});

test("gives up after the timeout while another process holds the lock", async () => {
  const path = await lockPath();
  await writeFile(path, "123");
  await expect(
    withFileLock(path, async () => "ran", { timeoutMs: 30, retryMs: 5 }),
  ).rejects.toBeInstanceOf(LockTimeoutError);
  expect(await exists(path)).toBe(true);
});
