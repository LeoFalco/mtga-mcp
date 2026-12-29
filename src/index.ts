#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { listDecks } from "./arena/decks";
import { withSession } from "./arena/index";
import { createServer } from "./mcp/server";

const server = createServer({ listDecks: () => withSession(listDecks) });
await server.connect(new StdioServerTransport());
