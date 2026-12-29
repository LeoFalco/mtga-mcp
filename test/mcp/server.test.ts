import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../src/mcp/server";

async function connect(
  listDecks: () =>
    | Promise<never[]>
    | Promise<{ id: string; name: string; format: string | undefined; description: string }[]>,
) {
  const server = createServer({ listDecks });
  const client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

test("list_decks returns the decks as JSON", async () => {
  const client = await connect(async () => [
    { id: "1", name: "A", format: "Standard", description: "" },
  ]);
  const result = await client.callTool({ name: "list_decks", arguments: {} });
  expect(result.isError).toBeFalsy();
  expect(result.content).toEqual([{ type: "text", text: expect.stringContaining('"name": "A"') }]);
});

test("list_decks reports failures as tool errors", async () => {
  const client = await connect(async () => {
    throw new Error("Close MTG Arena");
  });
  const result = await client.callTool({ name: "list_decks", arguments: {} });
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: "text", text: "Close MTG Arena" }]);
});
