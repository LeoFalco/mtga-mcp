import { describe, expect, test } from "bun:test";
import { create } from "@bufbuild/protobuf";
import type { CardCatalog, CardPrinting } from "../../src/arena/cards";
import { DeckEditError } from "../../src/arena/deck-edit";
import {
  checkDeck,
  createDeck,
  type DeckContext,
  deleteDeckById,
  exportDeck,
  importDeck,
  updateDeck,
  viewDeck,
} from "../../src/arena/deck-service";
import { CmdType } from "../../src/gen/envelope_pb";
import { FormatConfigSchema, FormatQuotaSchema } from "../../src/gen/formats_pb";

const id = "e780ec2f-3683-4140-b906-0d06bff538e2";
const printings: CardPrinting[] = [
  { grpId: 10, name: "Lightning Strike", set: "M19", collectorNumber: "152" },
  { grpId: 11, name: "Lightning Strike", set: "DMU", collectorNumber: "137" },
  { grpId: 20, name: "Shock", set: "M21", collectorNumber: "159" },
];
const catalog: CardCatalog = {
  nameOf: (grpId) => printings.find((p) => p.grpId === grpId)?.name,
  printing: (grpId) => printings.find((p) => p.grpId === grpId),
  // Titles 100 (Lightning Strike) and 300 (basic land) are in the fake format's sets.
  legalTitles: (sets) => new Set(sets.length > 0 ? [100, 300] : []),
  details: (grpId) =>
    ({
      10: { titleId: 100, rarity: 2, deckLimit: 0 },
      11: { titleId: 100, rarity: 2, deckLimit: 0 },
      20: { titleId: 200, rarity: 5, deckLimit: 0 },
      30: { titleId: 300, rarity: 1, deckLimit: 0 },
      40: { titleId: 400, rarity: 4, deckLimit: 0 },
      41: { titleId: 400, rarity: 3, deckLimit: 0 },
      50: { titleId: 100, rarity: 2, deckLimit: 250 },
    })[grpId],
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

describe("createDeck", () => {
  const newId = () => "11111111-2222-3333-4444-555555555555";

  test("previews a deck from text with the game's summary and sends nothing", async () => {
    const { context, sent } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const result = await createDeck(
      context,
      { name: "Burn", format: "Historic", text: "4 Shock\n\n2 Lightning Strike" },
      newId,
    );
    expect(result.saved).toBe(false);
    expect(result.deck).toMatchObject({ id: newId(), name: "Burn", format: "Historic" });
    expect(result.deck.zones.main).toEqual([{ grpId: 20, name: "Shock", quantity: 4 }]);
    expect(result.deck.zones.sideboard).toEqual([
      { grpId: 11, name: "Lightning Strike", quantity: 2 },
    ]);
    expect(sent).not.toContain(CmdType.DECK_UPSERT_DECK_V3);
  });

  test("saves with the Imported action and the client's attributes", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const payloads: unknown[] = [];
    const request = context.client.request;
    const spy: DeckContext = {
      ...context,
      client: {
        request: async (type, payload) => {
          payloads.push(payload);
          return request(type, payload);
        },
      },
    };
    const result = await createDeck(
      spy,
      { name: "Burn", format: "Historic", text: "4 Shock", dryRun: false },
      newId,
    );
    expect(result.saved).toBe(true);
    const upsert = payloads.find((p) => (p as { ActionType?: string } | undefined)?.ActionType) as {
      ActionType: string;
      Summary: { DeckTileId: number; Attributes: { name: string; value: string }[] };
    };
    expect(upsert.ActionType).toBe("Imported");
    expect(upsert.Summary.DeckTileId).toBe(20);
    expect(upsert.Summary.Attributes.map((a) => a.name)).toEqual([
      "Version",
      "TileID",
      "LastPlayed",
      "IsFavorite",
      "Format",
      "LastUpdated",
    ]);
  });

  test("copies another deck with the Cloned action", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const result = await createDeck(
      context,
      { name: "Copy", format: "Standard", copyFrom: id, dryRun: false },
      newId,
    );
    expect(result.deck.zones.main).toEqual([{ grpId: 10, name: "Lightning Strike", quantity: 4 }]);
  });

  test("a copy keeps the source's tile", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const payloads: { Summary?: { DeckTileId?: number } }[] = [];
    const request = context.client.request;
    const source = (await request(CmdType.DECK_GET_DECK_SUMMARIES_V3, {})) as {
      Summaries: Record<string, unknown>[];
    };
    const first = source.Summaries[0];
    if (first) first["DeckTileId"] = 20;
    const spy: DeckContext = {
      ...context,
      client: {
        request: async (type, payload) => {
          payloads.push(payload as { Summary?: { DeckTileId?: number } });
          return request(type, payload);
        },
      },
    };
    await createDeck(spy, { name: "Copy", format: "Standard", copyFrom: id, dryRun: false }, newId);
    expect(payloads.find((p) => p?.Summary)?.Summary?.DeckTileId).toBe(20);
  });

  test("refuses to copy a deck with no cards", async () => {
    const { context } = fakeServer([]);
    await expect(
      createDeck(context, { name: "Copy", format: "Standard", copyFrom: id }),
    ).rejects.toThrow("no cards");
  });

  test("refuses a name in use, also in its display form, and bad input", async () => {
    const { context, sent } = fakeServer([{ cardId: 10, quantity: 4 }]);
    await expect(
      createDeck(context, { name: " red   DECK ", format: "Standard", text: "1 Shock" }),
    ).rejects.toThrow("already exists");
    await expect(createDeck(context, { name: "X", format: "Standard" })).rejects.toThrow(
      "either text or copy_from",
    );
    await expect(
      createDeck(context, { name: "X", format: "Standard", text: "1 Nope" }),
    ).rejects.toThrow('no card named "Nope"');
    expect(sent).not.toContain(CmdType.DECK_UPSERT_DECK_V3);
  });
});

describe("checkDeck", () => {
  const owning = (cards: [number, number][]) => ({
    collection: async () => new Map(cards),
    formats: async () => [],
  });

  test("counts copies by card across printings and zones, skipping basic lands", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 3 },
      { cardId: 20, quantity: 2 },
      { cardId: 30, quantity: 20 },
    ]);
    const result = await checkDeck(
      context,
      id,
      owning([
        [11, 2],
        [20, 1],
      ]),
    );
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([
      { grpId: 10, name: "Lightning Strike", rarity: "common", needed: 3, owned: 2, missing: 1 },
      { grpId: 20, name: "Shock", rarity: "mythic", needed: 2, owned: 1, missing: 1 },
    ]);
    expect(result.wildcards).toEqual({ common: 1, uncommon: 0, rare: 0, mythic: 1 });
  });

  test("a full playset covers any number of copies, and unknown cards are reported", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 12 },
      { cardId: 99, quantity: 1 },
    ]);
    const result = await checkDeck(context, id, owning([[10, 4]]));
    expect(result.missing).toEqual([]);
    expect(result.unchecked).toEqual([99]);
    expect(result.complete).toBe(false);
  });
});

describe("checkDeck edge cases", () => {
  function withZones(zones: Record<string, { cardId: number; quantity: number }[]>) {
    const made = fakeServer([]);
    const request = made.context.client.request;
    const context: DeckContext = {
      ...made.context,
      client: {
        request: async (type, payload) =>
          type === CmdType.DECK_GET_DECK
            ? { MainDeck: [], Sideboard: [], CommandZone: [], Companions: [], ...zones }
            : request(type, payload),
      },
    };
    return context;
  }

  test("counts a companion that is also in the sideboard once", async () => {
    const context = withZones({
      Sideboard: [{ cardId: 20, quantity: 1 }],
      Companions: [{ cardId: 20, quantity: 1 }],
    });
    const result = await checkDeck(context, id, {
      collection: async () => new Map([[20, 1]]),
      formats: async () => [],
    });
    expect(result.complete).toBe(true);
  });

  test("uses the cheapest rarity among the printings the deck uses", async () => {
    const context = withZones({
      MainDeck: [{ cardId: 40, quantity: 2 }],
      Sideboard: [{ cardId: 41, quantity: 2 }],
    });
    const result = await checkDeck(context, id, {
      collection: async () => new Map(),
      formats: async () => [],
    });
    expect(result.missing).toEqual([
      { grpId: 41, name: undefined, rarity: "uncommon", needed: 4, owned: 0, missing: 4 },
    ]);
    expect(result.wildcards.uncommon).toBe(4);
  });

  test("warns when owned cards are unknown to the local database", async () => {
    const context = withZones({ MainDeck: [{ cardId: 20, quantity: 2 }] });
    const result = await checkDeck(context, id, {
      collection: async () => new Map([[95000, 4]]),
      formats: async () => [],
    });
    expect(result.note).toContain("1 cards the local card database does not know");
  });
});

describe("checkDeck legality", () => {
  const quota = (min: number, max: number) => create(FormatQuotaSchema, { min, max });
  const standard = create(FormatConfigSchema, {
    name: "Standard",
    formatType: 3,
    legalSets: ["M19"],
    bannedTitleIds: [400],
    mainDeckQuota: quota(60, 250),
    sideBoardQuota: quota(0, 15),
    commandZoneQuota: quota(0, 0),
  });
  const sources = {
    collection: async () => new Map<number, number>(),
    formats: async () => [standard],
  };

  test("reports banned cards, cards outside the format, extra copies and deck size", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 5 },
      { cardId: 20, quantity: 1 },
      { cardId: 40, quantity: 1 },
      { cardId: 30, quantity: 30 },
    ]);
    const { legality } = await checkDeck(context, id, sources);
    expect(legality).toMatchObject({ format: "Standard", checked: true, legal: false });
    expect(legality.problems.map((p) => [p.kind, p.grpId])).toEqual([
      ["too_many_copies", 10],
      ["not_in_format", 20],
      ["banned", 40],
      ["deck_size", undefined],
    ]);
    expect(legality.problems.at(-1)?.detail).toBe(
      "main deck has 37 cards, Standard needs 60 to 250",
    );
  });

  test("a legal deck passes, with basic lands unlimited", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 4 },
      { cardId: 30, quantity: 56 },
    ]);
    const { legality } = await checkDeck(context, id, sources);
    expect(legality).toEqual({
      format: "Standard",
      checked: true,
      legal: true,
      problems: [],
      notes: [],
    });
  });

  test("honors a card's own deck limit", async () => {
    const { context } = fakeServer([
      { cardId: 50, quantity: 12 },
      { cardId: 30, quantity: 48 },
    ]);
    const { legality } = await checkDeck(context, id, sources);
    expect(legality.problems).toEqual([]);
  });

  test("unknown cards and a failed set lookup keep the deck from passing", async () => {
    const { context } = fakeServer([
      { cardId: 10, quantity: 4 },
      { cardId: 99, quantity: 1 },
      { cardId: 30, quantity: 55 },
    ]);
    const blind: DeckContext = {
      ...context,
      catalog: { ...context.catalog, legalTitles: () => undefined },
    };
    const { legality } = await checkDeck(blind, id, sources);
    expect(legality.legal).toBe(false);
    expect(legality.problems).toEqual([]);
    expect(legality.notes).toHaveLength(2);
  });

  test("commander rules and a companion-only sideboard", async () => {
    const brawl = create(FormatConfigSchema, {
      name: "Standard",
      formatType: 3,
      legalSets: ["M19"],
      bannedAsCommanderTitleIds: [100],
      sideboardBehavior: 1,
    });
    const made = fakeServer([]);
    const request = made.context.client.request;
    const context: DeckContext = {
      ...made.context,
      client: {
        request: async (type, payload) =>
          type === CmdType.DECK_GET_DECK
            ? {
                MainDeck: [],
                Sideboard: [{ cardId: 20, quantity: 1 }],
                CommandZone: [{ cardId: 10, quantity: 1 }],
              }
            : request(type, payload),
      },
    };
    const { legality } = await checkDeck(context, id, { ...sources, formats: async () => [brawl] });
    expect(legality.problems.map((p) => `${p.kind} ${p.grpId}`).sort()).toEqual([
      "commander 10",
      "not_in_format 20",
      "sideboard 20",
    ]);
  });

  test("a failed format read still returns the collection check", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const result = await checkDeck(context, id, {
      collection: async () => new Map([[10, 4]]),
      formats: async () => {
        throw new Error("boom");
      },
    });
    expect(result.complete).toBe(true);
    expect(result.legality).toMatchObject({
      checked: false,
      reason: "Could not read the formats: boom",
    });
  });

  test("an unknown format is not checked", async () => {
    const { context } = fakeServer([{ cardId: 10, quantity: 4 }]);
    const { legality } = await checkDeck(context, id, { ...sources, formats: async () => [] });
    expect(legality).toMatchObject({
      checked: false,
      reason: 'The server has no format named "Standard"',
    });
  });
});

describe("deleteDeckById", () => {
  function deletable(answer: unknown = "Success") {
    const made = fakeServer([{ cardId: 10, quantity: 4 }]);
    const request = made.context.client.request;
    let gone = false;
    const sent: CmdType[] = [];
    const context: DeckContext = {
      ...made.context,
      client: {
        request: async (type, payload) => {
          sent.push(type);
          if (type === CmdType.DECK_DELETE_DECK) {
            gone = true;
            return answer;
          }
          if (type === CmdType.DECK_GET_DECK_SUMMARIES_V3 && gone) return { Summaries: [] };
          return request(type, payload);
        },
      },
    };
    return { context, sent };
  }

  test("only shows the deck by default", async () => {
    const { context, sent } = deletable();
    const result = await deleteDeckById(context, id, {});
    expect(result.deleted).toBe(false);
    expect(result.deck.name).toBe("Red Deck");
    expect(result.note).toContain("ask them to confirm by typing its name");
    expect(result.note).not.toContain("Red Deck");
    expect(sent).not.toContain(CmdType.DECK_DELETE_DECK);
  });

  test("refuses without the exact name", async () => {
    const { context, sent } = deletable();
    await expect(deleteDeckById(context, id, { dryRun: false })).rejects.toThrow(
      "Nothing was deleted",
    );
    await expect(
      deleteDeckById(context, id, { dryRun: false, confirmName: "red deck" }),
    ).rejects.toThrow("Nothing was deleted");
    expect(sent).not.toContain(CmdType.DECK_DELETE_DECK);
  });

  test("deletes with the displayed name and checks the deck is gone", async () => {
    const { context, sent } = deletable();
    const result = await deleteDeckById(context, id, { dryRun: false, confirmName: " Red Deck " });
    expect(result).toMatchObject({ deleted: true });
    expect(result.note).toBeUndefined();
    expect(sent.filter((t) => t === CmdType.DECK_DELETE_DECK)).toHaveLength(1);
  });

  test("sends the stored id and reports a deck still listed as not deleted", async () => {
    const made = fakeServer([{ cardId: 10, quantity: 4 }]);
    const request = made.context.client.request;
    const deleted: unknown[] = [];
    const context: DeckContext = {
      ...made.context,
      client: {
        request: async (type, payload) => {
          if (type === CmdType.DECK_DELETE_DECK) {
            deleted.push(payload);
            return "Success";
          }
          return request(type, payload);
        },
      },
    };
    const result = await deleteDeckById(context, id.toUpperCase(), {
      dryRun: false,
      confirmName: "Red Deck",
    });
    expect(deleted).toEqual([{ DeckId: id }]);
    expect(result.deleted).toBe(false);
  });

  test("refuses a premade deck, even as a preview, without sending the delete", async () => {
    const { context, sent } = deletable();
    const request = context.client.request;
    const premade: DeckContext = {
      ...context,
      client: {
        request: async (type, payload) => {
          const reply = await request(type, payload);
          if (type !== CmdType.DECK_GET_DECK_SUMMARIES_V3) return reply;
          const { Summaries } = reply as { Summaries: object[] };
          return { Summaries: Summaries.map((item) => ({ ...item, IsNetDeck: true })) };
        },
      },
    };
    await expect(deleteDeckById(premade, id, {})).rejects.toThrow("premade deck");
    await expect(
      deleteDeckById(premade, id, { dryRun: false, confirmName: "Red Deck" }),
    ).rejects.toThrow("premade deck");
    expect(sent).not.toContain(CmdType.DECK_DELETE_DECK);
  });

  test("fails when the server does not confirm", async () => {
    const { context } = deletable("Failure");
    await expect(
      deleteDeckById(context, id, { dryRun: false, confirmName: "Red Deck" }),
    ).rejects.toThrow("did not confirm");
  });
});
