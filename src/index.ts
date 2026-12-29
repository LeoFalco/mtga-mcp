#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { withCatalog } from "./arena/cards";
import { getCollection } from "./arena/collection";
import {
  checkDeck,
  createDeck,
  type DeckContext,
  deleteDeckById,
  exportDeck,
  importDeck,
  updateDeck,
  viewDeck,
} from "./arena/deck-service";
import { listDecks } from "./arena/decks";
import { getFormats } from "./arena/formats";
import { withSession } from "./arena/index";
import {
  installDirsFromEnv,
  languageFromEnv,
  localizeFromInstall,
  withTranslator,
} from "./arena/localization";
import { createServer } from "./mcp/server";

/** Opens the local card and name databases, then a Front Door session, for one call. */
function withDeckContext<T>(task: (context: DeckContext) => Promise<T>): Promise<T> {
  // Checked before any network call so a bad setting fails fast.
  const language = languageFromEnv();
  const dirs = installDirsFromEnv();
  return withCatalog(dirs, language, (catalog) =>
    withTranslator(dirs, language, (translate) =>
      withSession((client) => task({ client, catalog, translate })),
    ),
  );
}

const server = createServer({
  listDecks: async () => {
    const language = languageFromEnv();
    return localizeFromInstall(await withSession(listDecks), language, installDirsFromEnv());
  },
  getDeck: (deckId) => withDeckContext((context) => viewDeck(context, deckId)),
  updateDeck: (deckId, input) => withDeckContext((context) => updateDeck(context, deckId, input)),
  exportDeck: (deckId) => withDeckContext((context) => exportDeck(context, deckId)),
  importDeck: (deckId, input) => withDeckContext((context) => importDeck(context, deckId, input)),
  createDeck: (input) => withDeckContext((context) => createDeck(context, input)),
  deleteDeck: (deckId, input) =>
    withDeckContext((context) => deleteDeckById(context, deckId, input)),
  checkDeck: (deckId) =>
    withDeckContext((context) =>
      checkDeck(context, deckId, { collection: getCollection, formats: getFormats }),
    ),
});
await server.connect(new StdioServerTransport());
