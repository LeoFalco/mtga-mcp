import { CmdType } from "../gen/envelope_pb";
import type { DeckBody } from "./deck-edit";

export interface DeckSummary {
  readonly id: string;
  readonly name: string;
  readonly format: string | undefined;
  readonly description: string;
  /** A deck the game provides to everyone; read-only and not deletable. */
  readonly premade: boolean;
}

export interface Requester {
  request(type: CmdType, payload: unknown): Promise<unknown>;
}

export async function listDecks(client: Requester): Promise<DeckSummary[]> {
  const response = await client.request(CmdType.DECK_GET_DECK_SUMMARIES_V3, {});
  // An empty reply means no decks; any other unknown shape is a protocol change.
  if (response === undefined) return [];
  const summaries = (response as { Summaries?: unknown }).Summaries;
  if (!Array.isArray(summaries)) throw new Error("Unexpected deck list response from the server");
  return summaries.map(toDeckSummary);
}

function toDeckSummary(raw: unknown): DeckSummary {
  const summary = (raw ?? {}) as {
    DeckId?: unknown;
    Name?: unknown;
    Description?: unknown;
    Attributes?: unknown;
    IsNetDeck?: unknown;
  };
  return {
    id: String(summary.DeckId ?? ""),
    name: typeof summary.Name === "string" ? summary.Name : "",
    format: attribute(summary.Attributes, "Format"),
    description: typeof summary.Description === "string" ? summary.Description : "",
    premade: isPremade(summary),
  };
}

/** The server sends IsNetDeck only on the decks it provides; the player's own decks lack it. */
export function isPremade(summary: { readonly IsNetDeck?: unknown }): boolean {
  return summary.IsNetDeck === true;
}

function attribute(attributes: unknown, name: string): string | undefined {
  if (!Array.isArray(attributes)) return undefined;
  for (const item of attributes) {
    const { name: key, value } = (item ?? {}) as { name?: unknown; value?: unknown };
    if (key === name && typeof value === "string") return value;
  }
  return undefined;
}

export class DeckNotFoundError extends Error {
  override readonly name = "DeckNotFoundError";

  constructor(deckId: string) {
    super(`No deck with id ${deckId}`);
  }
}

/** A deck as the server sends it: the summary and the card lists, unknown fields included. */
export interface RawDeck {
  readonly summary: Record<string, unknown>;
  readonly body: DeckBody;
}

export async function getDeck(client: Requester, deckId: string): Promise<RawDeck> {
  const response = await client.request(CmdType.DECK_GET_DECK_SUMMARIES_V3, {});
  const summaries = (response as { Summaries?: unknown } | undefined)?.Summaries;
  if (!Array.isArray(summaries)) throw new Error("Unexpected deck list response from the server");
  const wanted = deckId.toLowerCase();
  const summary = summaries.find(
    (item) => String((item as { DeckId?: unknown } | null)?.DeckId ?? "").toLowerCase() === wanted,
  );
  if (!summary || typeof summary !== "object") throw new DeckNotFoundError(deckId);
  const body = await client.request(CmdType.DECK_GET_DECK, { DeckId: deckId });
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("Unexpected deck response from the server");
  }
  return { summary: summary as Record<string, unknown>, body: body as DeckBody };
}

/**
 * Saves a deck over the existing one with the same id, the way the game's deck builder does:
 * the whole summary and body are sent, so start from what getDeck returned.
 */
export async function saveDeck(
  client: Requester,
  deck: RawDeck,
  now: Date = new Date(),
  action: DeckAction = "Updated",
): Promise<unknown> {
  return client.request(CmdType.DECK_UPSERT_DECK_V3, {
    Summary: withLastUpdated(deck.summary, now),
    Deck: deck.body,
    ActionType: action,
  });
}

/** Values of the game's DeckActionType that this server sends; the upsert takes the name. */
export type DeckAction = "Updated" | "Imported" | "Cloned";

/** The client's deck version attribute (DeckServiceWrapperHelpers.DECK_VERSION). */
const DECK_VERSION = "11";

/** What the game stores as LastPlayed for a deck never played: DateTime.MinValue as JSON. */
const NEVER_PLAYED = JSON.stringify("0001-01-01T00:00:00");

/**
 * The summary the game sends for a new deck: the attributes its deck builder writes, a tile
 * card, and cosmetics copied from `base` when given.
 */
export function newDeckSummary(input: {
  deckId: string;
  name: string;
  format: string;
  tileId: number;
  base?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    DeckId: input.deckId,
    Name: input.name,
    Attributes: [
      { name: "Version", value: DECK_VERSION },
      { name: "TileID", value: JSON.stringify(input.tileId) },
      { name: "LastPlayed", value: NEVER_PLAYED },
      { name: "IsFavorite", value: "false" },
      { name: "Format", value: input.format },
    ],
    Description: typeof input.base?.["Description"] === "string" ? input.base["Description"] : "",
    DeckTileId: input.tileId,
    DeckArtId: typeof input.base?.["DeckArtId"] === "number" ? input.base["DeckArtId"] : 0,
    PreferredCosmetics: input.base?.["PreferredCosmetics"] ?? {
      Avatar: "",
      Sleeve: "",
      Pet: "",
      Title: "",
      Emotes: [],
    },
  };
}

/** The LastUpdated attribute holds a JSON string, the same as the game writes. */
function withLastUpdated(summary: Record<string, unknown>, now: Date): Record<string, unknown> {
  const value = JSON.stringify(now.toISOString());
  const attributes = Array.isArray(summary["Attributes"]) ? [...summary["Attributes"]] : [];
  const index = attributes.findIndex(
    (item) => (item as { name?: unknown } | null)?.name === "LastUpdated",
  );
  if (index >= 0) attributes[index] = { ...(attributes[index] as object), value };
  else attributes.push({ name: "LastUpdated", value });
  return { ...summary, Attributes: attributes };
}

/**
 * Deletes a deck with `Deck_DeleteDeck` (403). The server answers with the string "Success";
 * anything else is an error. This cannot be undone.
 */
export async function deleteDeck(client: Requester, deckId: string): Promise<void> {
  const response = await client.request(CmdType.DECK_DELETE_DECK, { DeckId: deckId });
  if (typeof response !== "string" || response.toLowerCase() !== "success") {
    throw new Error("The server did not confirm the deletion");
  }
}
