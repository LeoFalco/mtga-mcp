import { CmdType } from "../gen/envelope_pb";

export interface DeckSummary {
  readonly id: string;
  readonly name: string;
  readonly format: string | undefined;
  readonly description: string;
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
  };
  return {
    id: String(summary.DeckId ?? ""),
    name: typeof summary.Name === "string" ? summary.Name : "",
    format: attribute(summary.Attributes, "Format"),
    description: typeof summary.Description === "string" ? summary.Description : "",
  };
}

function attribute(attributes: unknown, name: string): string | undefined {
  if (!Array.isArray(attributes)) return undefined;
  for (const item of attributes) {
    const { name: key, value } = (item ?? {}) as { name?: unknown; value?: unknown };
    if (key === name && typeof value === "string") return value;
  }
  return undefined;
}
