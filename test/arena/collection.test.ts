import { expect, test } from "bun:test";
import { getCollection } from "../../src/arena/collection";
import { CmdType } from "../../src/gen/envelope_pb";

test("getCollection asks for the whole collection and keeps owned cards", async () => {
  const calls: unknown[] = [];
  const owned = await getCollection({
    request: async (type, payload) => {
      calls.push([type, payload]);
      return { cacheVersion: 132, cards: { "10": 4, "11": 0, x: 2, "20": 1 } };
    },
  });
  expect(calls).toEqual([[CmdType.CARD_GET_ALL_CARDS, { CacheVersion: -1 }]]);
  expect([...owned]).toEqual([
    [10, 4],
    [20, 1],
  ]);
});

test("getCollection rejects an unexpected reply", async () => {
  await expect(getCollection({ request: async () => ({ cards: [] }) })).rejects.toThrow(
    "Unexpected collection response",
  );
});
