import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZONE_NAMES } from "../arena/deck-edit";
import type { DeckView, UpdateDeckInput, UpdateDeckResult } from "../arena/deck-service";
import type { DeckSummary } from "../arena/decks";

export interface ServerDeps {
  readonly listDecks: () => Promise<DeckSummary[]>;
  readonly getDeck: (deckId: string) => Promise<DeckView>;
  readonly updateDeck: (deckId: string, input: UpdateDeckInput) => Promise<UpdateDeckResult>;
}

const zone = z.enum(ZONE_NAMES as [ZoneName, ...ZoneName[]]);
type ZoneName = (typeof ZONE_NAMES)[number];

/** Arena deck ids are GUIDs; not every one has RFC version bits, so the check is loose. */
const deckId = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Expected a deck id (GUID)",
  )
  .describe("Deck id from list_decks");

const change = z.object({
  action: z
    .enum(["add", "remove", "set"])
    .describe("add or remove that many copies, or set the exact number (0 removes the card)"),
  card: z
    .union([z.string().min(1), z.number().int().positive()])
    .describe("Card name, or its grpId as a number"),
  count: z.number().int().min(0),
  zone: zone.optional().describe("Deck zone; default main"),
  set: z.string().optional().describe("Set code to pick a printing, for example FDN"),
  collector_number: z.string().optional().describe("Collector number to pick a printing"),
});

export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer({ name: "mtga-mcp", version: "0.0.0" });

  server.registerTool(
    "list_decks",
    {
      title: "List decks",
      description:
        "Lists the decks saved in the player's MTG Arena account. Fails while the game is open.",
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => run(() => deps.listDecks()),
  );

  server.registerTool(
    "get_deck",
    {
      title: "Get deck",
      description:
        "Shows the cards of one deck by zone (main, sideboard, command, companion), with names and grpIds. Fails while the game is open.",
      inputSchema: { deck_id: deckId },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ deck_id }) => run(() => deps.getDeck(deck_id)),
  );

  server.registerTool(
    "update_deck",
    {
      title: "Update deck",
      description:
        "Adds, removes or sets cards in a deck and can rename it. By default it only previews the result (dry_run true); call again with dry_run false to save. Saving overwrites the deck on the account. It does not check format legality or card ownership. Fails while the game is open.",
      inputSchema: {
        deck_id: deckId,
        changes: z.array(change).default([]),
        name: z.string().optional().describe("New deck name"),
        dry_run: z.boolean().default(true).describe("Preview only; false saves the deck"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    ({ deck_id, changes, name, dry_run }) =>
      run(() =>
        deps.updateDeck(deck_id, {
          changes: changes.map((item) => ({
            action: item.action,
            card: item.card,
            count: item.count,
            ...(item.zone ? { zone: item.zone } : {}),
            ...(item.set ? { set: item.set } : {}),
            ...(item.collector_number ? { collectorNumber: item.collector_number } : {}),
          })),
          ...(name === undefined ? {} : { name }),
          dryRun: dry_run,
        }),
      ),
  );

  return server;
}

async function run(task: () => Promise<unknown>) {
  try {
    const result = await task();
    return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text" as const, text: message }] };
  }
}
