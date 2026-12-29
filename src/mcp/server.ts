import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DeckSummary } from "../arena/decks";

export interface ServerDeps {
  readonly listDecks: () => Promise<DeckSummary[]>;
}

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
    async () => {
      try {
        const decks = await deps.listDecks();
        return { content: [{ type: "text", text: JSON.stringify(decks, null, 2) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    },
  );

  return server;
}
