import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZONE_NAMES } from "../arena/deck-edit";
import {
  type CreateDeckInput,
  type CreateDeckResult,
  DECK_FORMATS,
  type DeckCheck,
  type DeckView,
  type DeleteDeckInput,
  type DeleteDeckResult,
  type ImportDeckInput,
  type ImportDeckResult,
  type UpdateDeckInput,
  type UpdateDeckResult,
} from "../arena/deck-service";
import type { DeckSummary } from "../arena/decks";

export interface ServerDeps {
  readonly listDecks: () => Promise<DeckSummary[]>;
  readonly getDeck: (deckId: string) => Promise<DeckView>;
  readonly updateDeck: (deckId: string, input: UpdateDeckInput) => Promise<UpdateDeckResult>;
  readonly exportDeck: (deckId: string) => Promise<{ text: string; unknownCards: number[] }>;
  readonly importDeck: (deckId: string, input: ImportDeckInput) => Promise<ImportDeckResult>;
  readonly createDeck: (input: CreateDeckInput) => Promise<CreateDeckResult>;
  readonly checkDeck: (deckId: string) => Promise<DeckCheck>;
  readonly deleteDeck: (deckId: string, input: DeleteDeckInput) => Promise<DeleteDeckResult>;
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
        "Lists the player's own decks in their MTG Arena account. The premade decks the game provides are left out and counted in hiddenPremade; pass include_premade true to list them too. When the user asks to see their decks and does not make clear whether they want the premade ones, ask them before calling; when you only need a deck's id for another task, do not ask. Each deck's premade field tells them apart; premade decks cannot be deleted. Fails while the game is open.",
      inputSchema: {
        include_premade: z
          .boolean()
          .default(false)
          .describe("Also list the premade decks the game provides"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ include_premade }) =>
      run(async () => {
        const all = await deps.listDecks();
        const decks = include_premade ? all : all.filter((deck) => !deck.premade);
        return { decks, hiddenPremade: all.length - decks.length };
      }),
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

  server.registerTool(
    "export_deck",
    {
      title: "Export deck",
      description:
        "Writes a deck as text in MTG Arena's export format with English card names (About, Commander, Companion, Deck, Sideboard sections; lines like '4 Lightning Strike (M19) 152'). Fails while the game is open.",
      inputSchema: { deck_id: deckId },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ deck_id }) => {
      try {
        const { text, unknownCards } = await deps.exportDeck(deck_id);
        const warning = unknownCards.length
          ? `\nLeft out cards the local card database does not know (grpId): ${unknownCards.join(", ")}`
          : "";
        return { content: [{ type: "text" as const, text: text + warning }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { isError: true, content: [{ type: "text" as const, text: message }] };
      }
    },
  );

  server.registerTool(
    "import_deck",
    {
      title: "Import deck",
      description:
        "Replaces all cards of an existing deck with a deck list in MTG Arena's text format; zones the text leaves out become empty (cards the local card database does not know are kept). A 'Name' line in the About section renames the deck unless name is given. Lines whose set and number do not pin one printing use the printing already in the deck, else the newest, and the result lists those choices. A line that cannot be read or names an unknown card stops the import. Previews unless dry_run is false; saving overwrites the deck. Fails while the game is open.",
      inputSchema: {
        deck_id: deckId,
        text: z.string().min(1).describe("Deck list in MTG Arena's import format"),
        name: z.string().optional().describe("New deck name"),
        dry_run: z.boolean().default(true).describe("Preview only; false saves the deck"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    ({ deck_id, text, name, dry_run }) =>
      run(() =>
        deps.importDeck(deck_id, {
          text,
          ...(name === undefined ? {} : { name }),
          dryRun: dry_run,
        }),
      ),
  );

  server.registerTool(
    "delete_deck",
    {
      title: "Delete deck",
      description:
        "Deletes a deck from the account. This cannot be undone. Refuses the premade decks the game provides. Without dry_run false it only shows the deck that would be deleted. To delete, first show the user the deck and get their explicit confirmation in chat, then call with dry_run false and confirm_name set to the deck's exact name as the user confirmed it; never fill confirm_name without that confirmation. Fails while the game is open.",
      inputSchema: {
        deck_id: deckId,
        confirm_name: z
          .string()
          .optional()
          .describe("The deck's exact name, as the user confirmed it; required to delete"),
        dry_run: z.boolean().default(true).describe("Preview only; false deletes the deck"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    ({ deck_id, confirm_name, dry_run }) =>
      run(() =>
        deps.deleteDeck(deck_id, {
          ...(confirm_name === undefined ? {} : { confirmName: confirm_name }),
          dryRun: dry_run,
        }),
      ),
  );

  server.registerTool(
    "check_deck",
    {
      title: "Check deck against collection",
      description:
        "Checks a deck against the player's collection and its format. Lists cards the player does not own enough copies of with the wildcards by rarity needed (copies count by card, any printing; basic lands skipped), and under legality banned cards, cards outside the format, too many copies, commander and companion-only sideboard rules and zone sizes, using the format rules the server sends; notes list anything it could not check. Does not show the wildcard balance. Fails while the game is open.",
      inputSchema: { deck_id: deckId },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ deck_id }) => run(() => deps.checkDeck(deck_id)),
  );

  server.registerTool(
    "create_deck",
    {
      title: "Create deck",
      description:
        "Creates a new deck from a deck list in MTG Arena's text format or as a copy of another deck. Refuses a name another deck already has. Lines whose set and number do not pin one printing use the newest, and the result lists those choices; a line that cannot be read or names an unknown card stops it. Previews unless dry_run is false. Fails while the game is open.",
      inputSchema: {
        name: z.string().min(1).describe("Name of the new deck"),
        format: z.enum(DECK_FORMATS).describe("Format the deck is filed under in the game"),
        text: z.string().min(1).optional().describe("Deck list in MTG Arena's import format"),
        copy_from: deckId.optional().describe("Id of a deck to copy; give this or text"),
        dry_run: z.boolean().default(true).describe("Preview only; false creates the deck"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ name, format, text, copy_from, dry_run }) =>
      run(() =>
        deps.createDeck({
          name,
          format,
          ...(text === undefined ? {} : { text }),
          ...(copy_from === undefined ? {} : { copyFrom: copy_from }),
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
