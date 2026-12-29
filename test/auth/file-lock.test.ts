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
  // Either may go first, but never both at once.
  const first = order[0]?.split(" ")[0];
  const second = first === "a" ? "b" : "a";
  expect(order).toEqual([`${first} start`, `${first} end`, `${second} start`, `${second} end`]);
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

test("only one of two waiters takes over a stale lock", async () => {
  const path = await lockPath();
  await writeFile(path, "dead");
  const old = new Date(Date.now() - 120_000);
  await utimes(path, old, old);
  let running = 0;
  let overlap = false;
  const task = async () => {
    running++;
    if (running > 1) overlap = true;
    await Bun.sleep(20);
    running--;
  };
  await Promise.all([
    withFileLock(path, task, { retryMs: 2 }),
    withFileLock(path, task, { retryMs: 2 }),
    withFileLock(path, task, { retryMs: 2 }),
  ]);
  expect(overlap).toBe(false);
  expect(await exists(path)).toBe(false);
});

test("does not remove a lock that another run took over", async () => {
  const path = await lockPath();
  await withFileLock(path, async () => {
    await writeFile(path, "someone else");
  });
  expect(await Bun.file(path).text()).toBe("someone else");
});

test("keeps a slow holder's lock fresh", async () => {
  const path = await lockPath();
  let holding = false;
  let overlap = false;
  await Promise.all([
    withFileLock(
      path,
      async () => {
        holding = true;
        await Bun.sleep(120);
        holding = false;
      },
      { staleMs: 60 },
    ),
    (async () => {
      await Bun.sleep(20);
      await withFileLock(
        path,
        async () => {
          overlap = holding;
        },
        { staleMs: 60, retryMs: 5 },
      );
    })(),
  ]);
  // Without the heartbeat the second run would take over after 60 ms, mid-task.
  expect(overlap).toBe(false);
});

test("gives up after the timeout while another process holds the lock", async () => {
  const path = await lockPath();
  await writeFile(path, "123");
  await expect(
    withFileLock(path, async () => "ran", { timeoutMs: 30, retryMs: 5 }),
  ).rejects.toBeInstanceOf(LockTimeoutError);
  expect(await exists(path)).toBe(true);
});
