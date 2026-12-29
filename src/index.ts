#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { listDecks } from "./arena/decks";
import { withSession } from "./arena/index";
import { installDirsFromEnv, languageFromEnv, localizeFromInstall } from "./arena/localization";
import { createServer } from "./mcp/server";

const server = createServer({
  listDecks: async () => {
    const language = languageFromEnv();
    return localizeFromInstall(await withSession(listDecks), language, installDirsFromEnv());
  },
});
await server.connect(new StdioServerTransport());
