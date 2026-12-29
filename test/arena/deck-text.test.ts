import { describe, expect, test } from "bun:test";
import { formatDeckText, parseDeckText, sectionHeaders } from "../../src/arena/deck-text";

const headers = sectionHeaders((key) =>
  key === "MainNav/DeckBuilder/Sideboard_Label" ? "Reserva" : undefined,
);

describe("parseDeckText", () => {
  test("reads the game's export format", () => {
    const parsed = parseDeckText(
      "About\nName My Deck\n\nCommander\n1 Atraxa (ONE) 1\n\nDeck\n4 Lightning Strike (M19) 152\n2x Shock\n\nSideboard\n1 Duress (XLN) 105a\n",
      headers,
    );
    expect(parsed.name).toBe("My Deck");
    expect(parsed.invalid).toEqual([]);
    expect(parsed.zones.command).toEqual([
      { count: 1, name: "Atraxa", set: "ONE", collectorNumber: "1", line: 5 },
    ]);
    expect(parsed.zones.main.map((l) => [l.count, l.name, l.set, l.collectorNumber])).toEqual([
      [4, "Lightning Strike", "M19", "152"],
      [2, "Shock", undefined, undefined],
    ]);
    expect(parsed.zones.sideboard[0]).toMatchObject({ name: "Duress", collectorNumber: "105a" });
  });

  test("fills main, sideboard and command zone in order when there are no headers", () => {
    const parsed = parseDeckText("4 A\n2 B\n\n1 C\n\n1 D\n\n1 E", headers);
    expect(parsed.zones.main.map((l) => l.name)).toEqual(["A", "B"]);
    expect(parsed.zones.sideboard.map((l) => l.name)).toEqual(["C"]);
    expect(parsed.zones.command.map((l) => l.name)).toEqual(["D", "E"]);
  });

  test("like the game, a block after a blank line goes to the next default zone even after a header", () => {
    const parsed = parseDeckText("Sideboard\n1 A\n\n4 B\n\n2 C", headers);
    expect(parsed.zones.main.map((l) => l.name)).toEqual(["B"]);
    expect(parsed.zones.sideboard.map((l) => l.name)).toEqual(["A", "C"]);
    expect(parsed.zones.command).toHaveLength(0);
  });

  test("ends the About section at a blank line and reports lines other than Name", () => {
    const parsed = parseDeckText("About\nName X\nFormat Standard\n\n4 A", headers);
    expect(parsed.name).toBe("X");
    expect(parsed.invalid).toEqual([{ line: 3, text: "Format Standard" }]);
    expect(parsed.zones.main.map((l) => l.name)).toEqual(["A"]);
  });

  test("accepts headers in the configured language, any case", () => {
    const parsed = parseDeckText("DECK\n4 A\nreserva\n1 B", headers);
    expect(parsed.zones.main).toHaveLength(1);
    expect(parsed.zones.sideboard).toHaveLength(1);
  });

  test("keeps names with parentheses and reports unreadable lines", () => {
    const parsed = parseDeckText("1 Fire // Ice (MH2) 290\n0 Zero\nhello", headers);
    expect(parsed.zones.main).toEqual([
      { count: 1, name: "Fire // Ice", set: "MH2", collectorNumber: "290", line: 1 },
    ]);
    expect(parsed.invalid).toEqual([
      { line: 2, text: "0 Zero" },
      { line: 3, text: "hello" },
    ]);
  });
});

test("formatDeckText writes sections in the game's order and skips empty zones", () => {
  const text = formatDeckText("X", {
    main: [{ quantity: 4, name: "A", set: "M19", collectorNumber: "1" }],
    sideboard: [],
    command: [{ quantity: 1, name: "C", set: undefined, collectorNumber: undefined }],
    companion: [],
  });
  expect(text).toBe("About\nName X\n\nCommander\n1 C\n\nDeck\n4 A (M19) 1\n");
});
