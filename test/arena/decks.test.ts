import { expect, test } from "bun:test";
import { listDecks } from "../../src/arena/decks";
import { CmdType } from "../../src/gen/envelope_pb";

test("listDecks maps the deck summaries", async () => {
  const calls: CmdType[] = [];
  const client = {
    request: async (type: CmdType) => {
      calls.push(type);
      return {
        Summaries: [
          {
            DeckId: "e780ec2f-3683-4140-b906-0d06bff538e2",
            Name: "Mono Red",
            Description: "",
            Attributes: [{ name: "Format", value: "Historic" }],
          },
        ],
      };
    },
  };
  expect(await listDecks(client)).toEqual([
    {
      id: "e780ec2f-3683-4140-b906-0d06bff538e2",
      name: "Mono Red",
      format: "Historic",
      description: "",
    },
  ]);
  expect(calls).toEqual([CmdType.DECK_GET_DECK_SUMMARIES_V3]);
});

test("listDecks returns an empty list when the account has no decks", async () => {
  expect(await listDecks({ request: async () => ({ Summaries: [] }) })).toEqual([]);
});

test("listDecks tolerates an empty response", async () => {
  expect(await listDecks({ request: async () => undefined })).toEqual([]);
});

test("listDecks fails on an unexpected response", async () => {
  await expect(listDecks({ request: async () => ({ summaries: [] }) })).rejects.toThrow(
    "Unexpected deck list response",
  );
});
