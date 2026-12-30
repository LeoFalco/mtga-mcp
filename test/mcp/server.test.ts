import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { UpdateDeckInput } from "../../src/arena/deck-service";
import { createServer, type ServerDeps } from "../../src/mcp/server";

const deck = {
  id: "e780ec2f-3683-4140-b906-0d06bff538e2",
  name: "A",
  format: "Standard",
  zones: { main: [], sideboard: [], command: [], companion: [] },
};

async function connect(overrides: Partial<ServerDeps> = {}) {
  const server = createServer({
    listDecks: async () => [],
    getDeck: async () => deck,
    updateDeck: async () => ({ saved: false, renamed: undefined, changes: [], deck }),
    exportDeck: async () => ({ text: "Deck\n1 A\n", unknownCards: [] }),
    createDeck: async () => ({ saved: false, deck, picked: [] }),
    deleteDeck: async () => ({ deleted: false, deck }),
    checkDeck: async () => ({
      complete: true,
      missing: [],
      wildcards: { common: 0, uncommon: 0, rare: 0, mythic: 0 },
      unchecked: [],
      legality: { format: "Standard", checked: true, legal: true, problems: [], notes: [] },
    }),
    importDeck: async () => ({
      saved: false,
      renamed: undefined,
      changes: [],
      deck,
      picked: [],
      keptUnknown: [],
    }),
    ...overrides,
  });
  const client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

const own = { id: "1", name: "A", format: "Standard", description: "", premade: false };
const premade = { id: "2", name: "B", format: "Alchemy", description: "", premade: true };

async function listed(decks: (typeof own)[], args: Record<string, unknown>) {
  const client = await connect({ listDecks: async () => decks });
  const result = await client.callTool({ name: "list_decks", arguments: args });
  expect(result.isError).toBeFalsy();
  const [content] = result.content as { text: string }[];
  return JSON.parse(content?.text ?? "");
}

test("list_decks hides premade decks by default and says how many", async () => {
  expect(await listed([own, premade], {})).toEqual({ decks: [own], hiddenPremade: 1 });
});

test("list_decks returns every deck with include_premade", async () => {
  expect(await listed([own, premade], { include_premade: true })).toEqual({
    decks: [own, premade],
    hiddenPremade: 0,
  });
});

test("list_decks tells the agent to ask when the user did not say which decks", async () => {
  const { tools } = await (await connect()).listTools();
  expect(tools.find((t) => t.name === "list_decks")?.description).toContain("ask them before");
});

test("list_decks reports failures as tool errors", async () => {
  const client = await connect({
    listDecks: async () => {
      throw new Error("Close MTG Arena");
    },
  });
  const result = await client.callTool({ name: "list_decks", arguments: {} });
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: "text", text: "Close MTG Arena" }]);
});

test("get_deck passes the deck id", async () => {
  let asked = "";
  const client = await connect({
    getDeck: async (id) => {
      asked = id;
      return deck;
    },
  });
  const result = await client.callTool({ name: "get_deck", arguments: { deck_id: deck.id } });
  expect(result.isError).toBeFalsy();
  expect(asked).toBe(deck.id);
});

test("update_deck previews by default and maps the change fields", async () => {
  let input: UpdateDeckInput | undefined;
  const client = await connect({
    updateDeck: async (_, received) => {
      input = received;
      return { saved: false, renamed: undefined, changes: [], deck };
    },
  });
  await client.callTool({
    name: "update_deck",
    arguments: {
      deck_id: deck.id,
      changes: [
        {
          action: "add",
          card: "Shock",
          count: 2,
          zone: "sideboard",
          set: "M21",
          collector_number: "159",
        },
      ],
    },
  });
  expect(input).toEqual({
    changes: [
      {
        action: "add",
        card: "Shock",
        count: 2,
        zone: "sideboard",
        set: "M21",
        collectorNumber: "159",
      },
    ],
    dryRun: true,
  });
});

test("update_deck saves only with dry_run false", async () => {
  let dryRun: boolean | undefined;
  const client = await connect({
    updateDeck: async (_, received) => {
      dryRun = received.dryRun;
      return { saved: true, renamed: undefined, changes: [], deck };
    },
  });
  await client.callTool({
    name: "update_deck",
    arguments: { deck_id: deck.id, name: "B", dry_run: false },
  });
  expect(dryRun).toBe(false);
});

test("get_deck accepts a GUID without RFC version bits", async () => {
  const client = await connect();
  const result = await client.callTool({
    name: "get_deck",
    arguments: { deck_id: "00000000-0000-0000-0000-000000000000" },
  });
  expect(result.isError).toBeFalsy();
});

test("update_deck rejects bad input before calling the server", async () => {
  let called = false;
  const client = await connect({
    updateDeck: async () => {
      called = true;
      return { saved: false, renamed: undefined, changes: [], deck };
    },
  });
  const result = await client.callTool({
    name: "update_deck",
    arguments: { deck_id: "not-a-uuid", changes: [] },
  });
  expect(result.isError).toBe(true);
  expect(called).toBe(false);
});

test("export_deck returns the text and warns about unknown cards", async () => {
  const client = await connect({
    exportDeck: async () => ({ text: "Deck\n1 A\n", unknownCards: [7] }),
  });
  const result = await client.callTool({ name: "export_deck", arguments: { deck_id: deck.id } });
  expect(result.content).toEqual([
    {
      type: "text",
      text: "Deck\n1 A\n\nLeft out cards the local card database does not know (grpId): 7",
    },
  ]);
});

test("import_deck previews by default", async () => {
  let dryRun: boolean | undefined;
  const client = await connect({
    importDeck: async (_, input) => {
      dryRun = input.dryRun;
      return { saved: false, renamed: undefined, changes: [], deck, picked: [], keptUnknown: [] };
    },
  });
  await client.callTool({ name: "import_deck", arguments: { deck_id: deck.id, text: "1 A" } });
  expect(dryRun).toBe(true);
});

test("create_deck previews by default and rejects unknown formats", async () => {
  let dryRun: boolean | undefined;
  const client = await connect({
    createDeck: async (input) => {
      dryRun = input.dryRun;
      return { saved: false, deck, picked: [] };
    },
  });
  await client.callTool({
    name: "create_deck",
    arguments: { name: "X", format: "Standard", text: "1 A" },
  });
  expect(dryRun).toBe(true);
  const bad = await client.callTool({
    name: "create_deck",
    arguments: { name: "X", format: "Gladiator", text: "1 A" },
  });
  expect(bad.isError).toBe(true);
});

test("check_deck is read-only and returns the check", async () => {
  const client = await connect();
  const tools = await client.listTools();
  expect(tools.tools.find((t) => t.name === "check_deck")?.annotations?.readOnlyHint).toBe(true);
  const result = await client.callTool({ name: "check_deck", arguments: { deck_id: deck.id } });
  expect(result.isError).toBeFalsy();
});

test("delete_deck previews by default and passes the confirmation through", async () => {
  const seen: unknown[] = [];
  const client = await connect({
    deleteDeck: async (_, input) => {
      seen.push(input);
      return { deleted: false, deck };
    },
  });
  const tools = await client.listTools();
  expect(tools.tools.find((t) => t.name === "delete_deck")?.annotations?.destructiveHint).toBe(
    true,
  );
  await client.callTool({ name: "delete_deck", arguments: { deck_id: deck.id } });
  await client.callTool({
    name: "delete_deck",
    arguments: { deck_id: deck.id, confirm_name: "X", dry_run: false },
  });
  expect(seen).toEqual([{ dryRun: true }, { confirmName: "X", dryRun: false }]);
});
