#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { listDecks } from "./arena/decks";
import { withSession } from "./arena/index";
import { loadTranslator, localizeDecks, type Translate } from "./arena/localization";
import { createServer } from "./mcp/server";

// Opened on first use and kept for the life of the process.
let translator: Promise<Translate> | undefined;
const translate = () => {
  translator ??= loadTranslator();
  return translator;
};

const server = createServer({
  listDecks: async () => localizeDecks(await withSession(listDecks), await translate()),
});
await server.connect(new StdioServerTransport());
