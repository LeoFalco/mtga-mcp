import { describe, expect, test } from "bun:test";
import type { CardCatalog, CardPrinting } from "../../src/arena/cards";
import { DeckEditError } from "../../src/arena/deck-edit";
import {
  type DeckContext,
  exportDeck,
  importDeck,
  updateDeck,
  viewDeck,
} from "../../src/arena/deck-service";
import { CmdType } from "../../src/gen/envelope_pb";

const id = "e780ec2f-3683-4140-b906-0d06bff538e2";
const printings: CardPrinting[] = [
  { grpId: 10, name: "Lightning Strike", set: "M19", collectorNumber: "152" },
  { grpId: 11, name: "Lightning Strike", set: "DMU", collectorNumber: "137" },
  { grpId: 20, name: "Shock", set: "M21", collectorNumber: "159" },
];
const catalog: CardCatalog = {
  nameOf: (grpId) => printings.find((p) => p.grpId === grpId)?.name,
  printing: (grpId) => printings.find((p) => p.grpId === grpId),
  printings: (name) => printings.filter((p) => p.name.toLowerCase() === name.toLowerCase()),
};

function fakeServer(main: { cardId: number; quantity: number }[]) {
  let body: Record<string, unknown> = { MainDeck: main, Sideboard: [], CardSkins: [] };
  let summary: Record<string, unknown> = {
    DeckId: id,
    Name: "?=?Loc/Decks/Red",
    Attributes: [{ name: "Format", value: "Standard" }],
  };
  const sent: CmdType[] = [];
  const context: DeckContext = {
    catalog,
    translate: (key) => (key === "Decks/Red" ? "Red Deck" : undefined),
    client: {
      request: async (type, payload) => {
        sent.push(type);
        if (type === CmdType.DECK_GET_DECK_SUMMARIES_V3) return { Summaries: [summary] };
        if (type === CmdType.DECK_GET_DECK) return body;
        if (type === CmdType.DECK_UPSERT_DECK_V3) {
          const p = payload as { Summary: Record<string, unknown>; Deck: Record<string, unknown> };
          summary = p.Summary;
          body = p.Deck;
          return p.Summary;
        }
        throw new Error(`unexpected ${type}`);
      },
    },
  };
  return { context, sent };
}

test("viewDeck names the cards and the deck", async () => {
  const { context } = fakeServer([
    { cardId: 10, quantity: 4 },
    { cardId: 99, quantity: 1 },
  ]);
  const view = await viewDeck(context, id);
  expect(view.name).toBe("Red Deck");
  expect(view.format).toBe("Standard");
  expect(view.zones.main).toEqual([
    { grpId: 10, name: "Lightning Strike", quantity: 4 },
    { grpId: 99, name: undefined, quantity: 1 },
  ]);
  expect(view.zones.sideboard).toEqual([]);
});

describe("updateDeck", () => {
  test("previews by default and sends nothing", async () => {
    const { context, sent } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const result = await updateDeck(context, id, {
      changes: [{ action: "remove", card: "Lightning Strike", count: 1 }],
    });
    expect(result.saved).toBe(false);
    expect(result.changes).toEqual([
      { zone: "main", grpId: 10, name: "Lightning Strike", before: 4, after: 3 },
    ]);
    expect(result.deck.zones.main).toEqual([{ grpId: 10, name: "Lightning Strike", quantity: 3 }]);
    expect(sent).not.toContain(CmdType.DECK_UPSERT_DECK_V3);
  });

  test("saves when dryRun is false and returns what the server holds", async () => {
    const { context, sent } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const result = await updateDeck(context, id, {
      changes: [{ action: "add", card: "Shock", count: 2, zone: "sideboard" }],
      name: "Burn",
      dryRun: false,
    });
    expect(result.saved).toBe(true);
    expect(result.renamed).toEqual({ from: "Red Deck", to: "Burn" });
    expect(result.deck.name).toBe("Burn");
    expect(result.deck.zones.sideboard).toEqual([{ grpId: 20, name: "Shock", quantity: 2 }]);
    expect(sent.filter((t) => t === CmdType.DECK_UPSERT_DECK_V3)).toHaveLength(1);
  });

  test("reports a save as saved when only the read-back fails", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    let saved = false;
    const request = context.client.request;
    const flaky = {
      ...context,
      client: {
        request: async (type: CmdType, payload: unknown) => {
          if (type === CmdType.DECK_UPSERT_DECK_V3) saved = true;
          else if (saved) throw new Error("connection lost");
          return request(type, payload);
        },
      },
    };
    const result = await updateDeck(flaky, id, {
      changes: [{ action: "add", card: 10, count: 1 }],
      dryRun: false,
    });
    expect(result.saved).toBe(true);
    expect(result.note).toContain("Saved");
    expect(result.deck.zones.main).toEqual([{ grpId: 10, name: "Lightning Strike", quantity: 5 }]);
  });

  test("picks the printing already in the deck", async () => {
    const { context } = fakeServer([{ cardId: 11, quantity: 2 }]);
    const result = await updateDeck(context, id, {
      changes: [{ action: "add", card: "lightning strike", count: 1 }],
    });
    expect(result.changes[0]).toMatchObject({ grpId: 11, after: 3 });
  });

  test("asks to choose between printings, or takes set and collector number", async () => {
    const { context } = fakeServer([]);
    await expect(
      updateDeck(context, id, { changes: [{ action: "add", card: "Lightning Strike", count: 1 }] }),
    ).rejects.toThrow("has 2 printings");
    const result = await updateDeck(context, id, {
      changes: [
        { action: "add", card: "Lightning Strike", count: 1, set: "m19", collectorNumber: "152" },
      ],
    });
    expect(result.changes[0]?.grpId).toBe(10);
  });

  test("accepts a grpId and rejects unknown names", async () => {
    const { context } = fakeServer([]);
    const result = await updateDeck(context, id, {
      changes: [{ action: "add", card: 777, count: 1 }],
    });
    expect(result.changes[0]).toMatchObject({ grpId: 777, name: undefined, after: 1 });
    await expect(
      updateDeck(context, id, { changes: [{ action: "add", card: "Nope", count: 1 }] }),
    ).rejects.toThrow("No card named");
  });

  test("refuses edits that change nothing and empty names", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    await expect(updateDeck(context, id, { changes: [] })).rejects.toBeInstanceOf(DeckEditError);
    await expect(updateDeck(context, id, { changes: [], name: "  " })).rejects.toThrow("empty");
  });
});

describe("exportDeck", () => {
  test("writes the game's format and lists unknown cards", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 4 },
      { cardId: 99, quantity: 1 },
    ]);
    const { text, unknownCards } = await exportDeck(context, id);
    expect(text).toBe("About\nName Red Deck\n\nDeck\n4 Lightning Strike (M19) 152\n");
    expect(unknownCards).toEqual([99]);
  });
});

describe("importDeck", () => {
  test("replaces the zones, keeping the printing already in the deck", async () => {
    const { context, sent } = fakeServer([
      { cardId: 11, quantity: 2 },
      { cardId: 20, quantity: 1 },
    ]);
    const result = await importDeck(context, id, {
      text: "Deck\n3 Lightning Strike\n\nSideboard\n2 Shock (M21) 159\n",
    });
    expect(result.saved).toBe(false);
    expect(result.deck.zones.main).toEqual([{ grpId: 11, name: "Lightning Strike", quantity: 3 }]);
    expect(result.deck.zones.sideboard).toEqual([{ grpId: 20, name: "Shock", quantity: 2 }]);
    expect(result.picked).toEqual([
      { line: 2, grpId: 11, name: "Lightning Strike", set: "DMU", collectorNumber: "137" },
    ]);
    expect(sent).not.toContain(CmdType.DECK_UPSERT_DECK_V3);
  });

  test("uses the newest printing for a card not in the deck and saves on request", async () => {
    const { context } = fakeServer([{ cardId: 20, quantity: 4 }]);
    const result = await importDeck(context, id, { text: "4 Lightning Strike", dryRun: false });
    expect(result.saved).toBe(true);
    expect(result.deck.zones.main).toEqual([{ grpId: 11, name: "Lightning Strike", quantity: 4 }]);
    expect(result.changes).toEqual([
      { zone: "main", grpId: 20, name: "Shock", before: 4, after: 0 },
      { zone: "main", grpId: 11, name: "Lightning Strike", before: 0, after: 4 },
    ]);
  });

  test("stops on any line it cannot read or match, saving nothing", async () => {
    const { context, sent } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const attempt = importDeck(context, id, {
      text: "4 Lightning Strike (M19) 152\nfour Shock\n2 Nope",
      dryRun: false,
    });
    await expect(attempt).rejects.toThrow(
      /line 2: cannot read "four Shock".*line 3: no card named "Nope"/,
    );
    expect(sent).not.toContain(CmdType.DECK_UPSERT_DECK_V3);
  });

  test("falls back to the name when set and number match no printing, and reports it", async () => {
    const { context } = fakeServer([{ cardId: 20, quantity: 1 }]);
    const result = await importDeck(context, id, {
      text: "1 Shock (XXX) 1\n2 Lightning Strike (M19) 999",
    });
    expect(result.picked).toEqual([
      { line: 1, grpId: 20, name: "Shock", set: "M21", collectorNumber: "159", requested: "XXX 1" },
      {
        line: 2,
        grpId: 10,
        name: "Lightning Strike",
        set: "M19",
        collectorNumber: "152",
        requested: "M19 999",
      },
    ]);
  });

  test("keeps cards the catalog does not know and renames from the About section", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 4 },
      { cardId: 99, quantity: 1 },
    ]);
    const result = await importDeck(context, id, {
      text: "About\nName Burn\n\nDeck\n3 Lightning Strike (M19) 152",
    });
    expect(result.keptUnknown).toEqual([99]);
    expect(result.renamed).toEqual({ from: "Red Deck", to: "Burn" });
    expect(result.changes.map((c) => c.grpId)).toEqual([10]);
  });

  test("round-trips an export", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const { text } = await exportDeck(context, id);
    await expect(importDeck(context, id, { text })).rejects.toThrow("leave the deck as it is");
  });
});
