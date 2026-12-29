import { expect, test } from "bun:test";
import { serialize } from "../../src/arena/serialize";

test("serialize runs tasks one after another, even after a failure", async () => {
  const run = serialize();
  const order: string[] = [];
  const task =
    (name: string, fail = false) =>
    async () => {
      order.push(`start ${name}`);
      await Bun.sleep(1);
      order.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    };
  const results = await Promise.allSettled([run(task("a", true)), run(task("b"))]);
  expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  expect(results[1]).toEqual({ status: "fulfilled", value: "b" });
});
