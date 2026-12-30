import { expect, test } from "bun:test";
import { DeckNotFoundError, getDeck, listDecks, saveDeck } from "../../src/arena/decks";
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
      premade: false,
    },
  ]);
  expect(calls).toEqual([CmdType.DECK_GET_DECK_SUMMARIES_V3]);
});

test("listDecks marks only decks the server flags with IsNetDeck as premade", async () => {
  const Summaries = [
    { DeckId: "1", IsNetDeck: true },
    { DeckId: "2", IsNetDeck: false },
    { DeckId: "3" },
  ];
  const decks = await listDecks({ request: async () => ({ Summaries }) });
  expect(decks.map((deck) => deck.premade)).toEqual([true, false, false]);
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

const summary = {
  DeckId: "e780ec2f-3683-4140-b906-0d06bff538e2",
  Name: "Mono Red",
  Attributes: [
    { name: "Version", value: "11" },
    { name: "LastUpdated", value: '"2022-12-29T22:46:28.6397533-03:00"' },
  ],
  PreferredCosmetics: { Sleeve: "s" },
};

function recorder(replies: Partial<Record<CmdType, unknown>>) {
  const calls: { type: CmdType; payload: unknown }[] = [];
  return {
    calls,
    client: {
      request: async (type: CmdType, payload: unknown) => {
        calls.push({ type, payload });
        return replies[type];
      },
    },
  };
}

test("getDeck returns the raw summary and body", async () => {
  const body = { MainDeck: [{ cardId: 1, quantity: 4 }], CardSkins: [] };
  const { calls, client } = recorder({
    [CmdType.DECK_GET_DECK_SUMMARIES_V3]: { Summaries: [summary] },
    [CmdType.DECK_GET_DECK]: body,
  });
  const deck = await getDeck(client, summary.DeckId.toUpperCase());
  expect(deck).toEqual({ summary, body });
  expect(calls[1]).toEqual({
    type: CmdType.DECK_GET_DECK,
    payload: { DeckId: summary.DeckId.toUpperCase() },
  });
});

test("getDeck fails for an unknown deck without asking for its cards", async () => {
  const { calls, client } = recorder({ [CmdType.DECK_GET_DECK_SUMMARIES_V3]: { Summaries: [] } });
  await expect(getDeck(client, "x")).rejects.toBeInstanceOf(DeckNotFoundError);
  expect(calls).toHaveLength(1);
});

test("saveDeck sends the whole deck as an update and stamps LastUpdated", async () => {
  const { calls, client } = recorder({});
  const body = { MainDeck: [{ cardId: 1, quantity: 4 }], CardSkins: [{ GrpId: 1, CCV: "DA" }] };
  await saveDeck(client, { summary, body }, new Date("2026-12-29T12:00:00Z"));
  expect(calls).toEqual([
    {
      type: CmdType.DECK_UPSERT_DECK_V3,
      payload: {
        Summary: {
          ...summary,
          Attributes: [
            { name: "Version", value: "11" },
            { name: "LastUpdated", value: '"2026-12-29T12:00:00.000Z"' },
          ],
        },
        Deck: body,
        ActionType: "Updated",
      },
    },
  ]);
});
