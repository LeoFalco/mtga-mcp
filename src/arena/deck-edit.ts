/** Deck zones as the server names them, keyed by the short names the tools use. */
export const ZONES = {
  main: "MainDeck",
  sideboard: "Sideboard",
  command: "CommandZone",
  companion: "Companions",
} as const;
export type ZoneName = keyof typeof ZONES;
export const ZONE_NAMES = Object.keys(ZONES) as ZoneName[];

export interface DeckCard {
  readonly cardId: number;
  readonly quantity: number;
}

/** A deck body as the server sends it; fields this project does not know are kept. */
export type DeckBody = Record<string, unknown>;

export interface CardChange {
  readonly action: "add" | "remove" | "set";
  readonly grpId: number;
  readonly count: number;
  readonly zone: ZoneName;
}

export interface ZoneDiff {
  readonly zone: ZoneName;
  readonly grpId: number;
  readonly before: number;
  readonly after: number;
}

export class DeckEditError extends Error {
  override readonly name = "DeckEditError";
}

/** Reads one zone as card id to quantity, merging repeated entries. */
export function zoneCards(body: DeckBody, zone: ZoneName): Map<number, number> {
  const cards = new Map<number, number>();
  const list = body[ZONES[zone]];
  if (!Array.isArray(list)) return cards;
  for (const item of list) {
    const { cardId, quantity } = (item ?? {}) as { cardId?: unknown; quantity?: unknown };
    if (typeof cardId !== "number" || typeof quantity !== "number") continue;
    cards.set(cardId, (cards.get(cardId) ?? 0) + quantity);
  }
  return cards;
}

/**
 * Applies the changes to a copy of the body. Cards keep their order; new cards go to the end
 * of their zone and cards that reach zero leave it. Other fields of the body are untouched.
 */
export function applyChanges(
  body: DeckBody,
  changes: readonly CardChange[],
): { body: DeckBody; diff: ZoneDiff[] } {
  const zones = new Map<ZoneName, Map<number, number>>();
  const before = new Map<string, number>();
  for (const change of changes) {
    if (!Number.isInteger(change.count) || change.count < 0) {
      throw new DeckEditError(`Count must be a whole number of zero or more, got ${change.count}`);
    }
    if (change.action !== "set" && change.count === 0) {
      throw new DeckEditError(`${change.action} needs a count of at least 1`);
    }
    let cards = zones.get(change.zone);
    if (!cards) {
      cards = zoneCards(body, change.zone);
      zones.set(change.zone, cards);
    }
    const key = `${change.zone}:${change.grpId}`;
    const current = cards.get(change.grpId) ?? 0;
    if (!before.has(key)) before.set(key, current);
    let next = change.count;
    if (change.action === "add") next = current + change.count;
    if (change.action === "remove") {
      if (change.count > current) {
        throw new DeckEditError(
          `Cannot remove ${change.count} of card ${change.grpId} from ${change.zone}: it has ${current}`,
        );
      }
      next = current - change.count;
    }
    cards.set(change.grpId, next);
  }

  const result: DeckBody = { ...body };
  for (const [zone, cards] of zones) result[ZONES[zone]] = rebuildZone(body, zone, cards);
  const diff: ZoneDiff[] = [];
  for (const [key, was] of before) {
    const [zone, id] = key.split(":") as [ZoneName, string];
    const grpId = Number(id);
    const after = zones.get(zone)?.get(grpId) ?? 0;
    if (after !== was) diff.push({ zone, grpId, before: was, after });
  }
  return { body: result, diff };
}

/**
 * Writes the new quantities into the zone's own entries, so fields this project does not know
 * stay; repeated entries of one card fold into the first, entries it cannot read are kept as
 * they are, and new cards go to the end.
 */
function rebuildZone(body: DeckBody, zone: ZoneName, cards: Map<number, number>): unknown[] {
  const list = body[ZONES[zone]];
  const out: unknown[] = [];
  const seen = new Set<number>();
  for (const item of Array.isArray(list) ? list : []) {
    const { cardId, quantity } = (item ?? {}) as { cardId?: unknown; quantity?: unknown };
    if (typeof cardId !== "number" || typeof quantity !== "number") {
      out.push(item);
      continue;
    }
    if (seen.has(cardId)) continue;
    seen.add(cardId);
    const next = cards.get(cardId) ?? 0;
    if (next > 0) out.push({ ...(item as object), quantity: next });
  }
  for (const [cardId, quantity] of cards) {
    if (!seen.has(cardId) && quantity > 0) out.push({ cardId, quantity });
  }
  return out;
}
