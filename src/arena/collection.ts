import { CmdType } from "../gen/envelope_pb";
import type { Requester } from "./decks";

/**
 * The player's cards as copies per grpId, from `Card_GetAllCards`. A cache version of -1 asks
 * for the whole collection, as the game does when it has no cached copy.
 */
export async function getCollection(client: Requester): Promise<Map<number, number>> {
  const response = await client.request(CmdType.CARD_GET_ALL_CARDS, { CacheVersion: -1 });
  const cards = (response as { cards?: unknown } | undefined)?.cards;
  if (typeof cards !== "object" || cards === null || Array.isArray(cards)) {
    throw new Error("Unexpected collection response from the server");
  }
  const owned = new Map<number, number>();
  for (const [key, value] of Object.entries(cards)) {
    const grpId = Number(key);
    if (Number.isInteger(grpId) && typeof value === "number" && value > 0) owned.set(grpId, value);
  }
  return owned;
}
