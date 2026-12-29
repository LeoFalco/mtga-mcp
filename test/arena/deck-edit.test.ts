import { describe, expect, test } from "bun:test";
import { applyChanges, DeckEditError, zoneCards } from "../../src/arena/deck-edit";

const body = {
  MainDeck: [
    { cardId: 1, quantity: 4 },
    { cardId: 2, quantity: 2 },
  ],
  Sideboard: [],
  CommandZone: [],
  Companions: [],
  CardSkins: [{ GrpId: 1, CCV: "DA" }],
};

describe("applyChanges", () => {
  test("adds, removes and sets cards, keeping order and other fields", () => {
    const { body: result, diff } = applyChanges(body, [
      { action: "remove", grpId: 1, count: 1, zone: "main" },
      { action: "add", grpId: 3, count: 2, zone: "main" },
      { action: "set", grpId: 2, count: 0, zone: "main" },
      { action: "add", grpId: 9, count: 1, zone: "sideboard" },
    ]);
    expect(result["MainDeck"]).toEqual([
      { cardId: 1, quantity: 3 },
      { cardId: 3, quantity: 2 },
    ]);
    expect(result["Sideboard"]).toEqual([{ cardId: 9, quantity: 1 }]);
    expect(result["CardSkins"]).toEqual(body.CardSkins);
    expect(diff).toEqual([
      { zone: "main", grpId: 1, before: 4, after: 3 },
      { zone: "main", grpId: 3, before: 0, after: 2 },
      { zone: "main", grpId: 2, before: 2, after: 0 },
      { zone: "sideboard", grpId: 9, before: 0, after: 1 },
    ]);
    expect(body.MainDeck[0]).toEqual({ cardId: 1, quantity: 4 });
  });

  test("reports only net changes", () => {
    const { diff } = applyChanges(body, [
      { action: "add", grpId: 1, count: 1, zone: "main" },
      { action: "remove", grpId: 1, count: 1, zone: "main" },
    ]);
    expect(diff).toEqual([]);
  });

  test("refuses to remove more than the zone has", () => {
    expect(() =>
      applyChanges(body, [{ action: "remove", grpId: 2, count: 3, zone: "main" }]),
    ).toThrow(DeckEditError);
  });

  test("refuses bad counts", () => {
    expect(() => applyChanges(body, [{ action: "add", grpId: 2, count: 0, zone: "main" }])).toThrow(
      DeckEditError,
    );
    expect(() =>
      applyChanges(body, [{ action: "set", grpId: 2, count: -1, zone: "main" }]),
    ).toThrow(DeckEditError);
    expect(() =>
      applyChanges(body, [{ action: "add", grpId: 2, count: 1.5, zone: "main" }]),
    ).toThrow(DeckEditError);
  });

  test("creates a zone the body did not have", () => {
    const { body: result } = applyChanges({ MainDeck: [] }, [
      { action: "add", grpId: 5, count: 1, zone: "command" },
    ]);
    expect(result["CommandZone"]).toEqual([{ cardId: 5, quantity: 1 }]);
  });
});

test("keeps unknown fields and unreadable entries, folding repeats", () => {
  const { body: result } = applyChanges(
    {
      MainDeck: [
        { cardId: 1, quantity: 2, extra: "x" },
        { cardId: "?", quantity: 1 },
        { cardId: 1, quantity: 1 },
      ],
    },
    [{ action: "add", grpId: 1, count: 1, zone: "main" }],
  );
  expect(result["MainDeck"]).toEqual([
    { cardId: 1, quantity: 4, extra: "x" },
    { cardId: "?", quantity: 1 },
  ]);
});

test("zoneCards merges repeated entries and skips bad ones", () => {
  const cards = zoneCards(
    { MainDeck: [{ cardId: 1, quantity: 2 }, { cardId: 1, quantity: 1 }, { cardId: "x" }] },
    "main",
  );
  expect([...cards]).toEqual([[1, 3]]);
});
