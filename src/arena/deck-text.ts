import type { ZoneName } from "./deck-edit";
import type { Translate } from "./localization";

/** One card line of a deck list: `4 Lightning Strike (M19) 152`. Set and number are optional. */
export interface DeckLine {
  readonly count: number;
  readonly name: string;
  readonly set: string | undefined;
  readonly collectorNumber: string | undefined;
  /** 1-based line number in the text, for error messages. */
  readonly line: number;
}

export interface ParsedDeckText {
  readonly zones: Record<ZoneName, DeckLine[]>;
  /** From a `Name ...` line in the About section, as the game exports it. */
  readonly name: string | undefined;
  /** Lines that are neither a header nor a card. */
  readonly invalid: { readonly line: number; readonly text: string }[];
}

type Section = ZoneName | "about";

/** Localization keys of the section headers the game's importer accepts. */
const HEADER_KEYS: Record<Section, string> = {
  main: "MainNav/DeckBuilder/Deck_Label",
  sideboard: "MainNav/DeckBuilder/Sideboard_Label",
  command: "MainNav/DeckBuilder/Commander",
  companion: "MainNav/DeckBuilder/Companion",
  about: "MainNav/DeckImporter/Metadata",
};

const ENGLISH_HEADERS: Record<Section, string> = {
  main: "Deck",
  sideboard: "Sideboard",
  command: "Commander",
  companion: "Companion",
  about: "About",
};

/** Blocks without a header fill these in order, as in the game. */
const DEFAULT_SECTIONS: ZoneName[] = ["main", "sideboard", "command"];

const CARD_LINE = /^(\d+)x?\s+(.+?)(?:\s+\(([A-Za-z0-9_]+)\)(?:\s+(\S+))?)?$/;

/** Header text to section: English plus the configured language. */
export function sectionHeaders(translate: Translate): Map<string, Section> {
  const headers = new Map<string, Section>();
  for (const section of Object.keys(HEADER_KEYS) as Section[]) {
    headers.set(ENGLISH_HEADERS[section].toLowerCase(), section);
    const local = translate(HEADER_KEYS[section]);
    if (local) headers.set(local.toLowerCase(), section);
  }
  return headers;
}

/**
 * Parses a deck list the way the game's importer reads it: a header line switches section, and
 * each block after a blank line that has no header of its own goes to the next of main,
 * sideboard and command zone (counting only such blocks), even after a header.
 */
export function parseDeckText(text: string, headers: Map<string, Section>): ParsedDeckText {
  const zones: Record<ZoneName, DeckLine[]> = {
    main: [],
    sideboard: [],
    command: [],
    companion: [],
  };
  const invalid: { line: number; text: string }[] = [];
  let name: string | undefined;
  let section: Section | undefined;
  let nextDefault = 0;
  let blankBefore = false;
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) {
      blankBefore = true;
      continue;
    }
    const header = headers.get(line.toLowerCase());
    if (header) {
      section = header;
      blankBefore = false;
      continue;
    }
    if (section === undefined || blankBefore) {
      section = DEFAULT_SECTIONS[Math.min(nextDefault++, DEFAULT_SECTIONS.length - 1)];
    }
    blankBefore = false;
    if (section === "about") {
      const match = /^name\s+(.+)$/i.exec(line);
      if (match?.[1]) name = match[1].trim();
      else invalid.push({ line: index + 1, text: line });
      continue;
    }
    const card = CARD_LINE.exec(line);
    const count = Number(card?.[1]);
    if (!card?.[2] || !Number.isInteger(count) || count < 1) {
      invalid.push({ line: index + 1, text: line });
      continue;
    }
    if (section) {
      zones[section].push({
        count,
        name: card[2].trim(),
        set: card[3],
        collectorNumber: card[4],
        line: index + 1,
      });
    }
  }
  return { zones, name, invalid };
}

export interface ExportCard {
  readonly quantity: number;
  readonly name: string;
  readonly set: string | undefined;
  readonly collectorNumber: string | undefined;
}

/** Writes a deck list in the game's export format, with English headers. */
export function formatDeckText(
  name: string,
  zones: Record<ZoneName, readonly ExportCard[]>,
): string {
  const blocks = [`${ENGLISH_HEADERS.about}\nName ${name}`];
  for (const zone of ["command", "companion", "main", "sideboard"] as const) {
    if (zones[zone].length === 0) continue;
    const lines = zones[zone].map((card) =>
      [
        card.quantity,
        card.name,
        card.set ? `(${card.set})` : "",
        card.set ? (card.collectorNumber ?? "") : "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    );
    blocks.push([ENGLISH_HEADERS[zone], ...lines].join("\n"));
  }
  return `${blocks.join("\n\n")}\n`;
}
