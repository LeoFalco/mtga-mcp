# mtga-mcp

MCP server that reads and edits MTG Arena decks by talking to the Arena Front Door
protocol directly. Personal hobby project; it is unofficial and may break on any
client update.

## Rules

- Everything in the repository is in English: code, identifiers, comments, commit messages.
- Stack: Bun 1.5 and TypeScript in strict mode. Tests with `bun test`, lint and format
  with Biome, type check with `tsc --noEmit`. Run `bun run preflight` before every push (the Husky
  `pre-push` hook runs it; `pre-commit` runs Biome on the staged files);
  CI runs the same steps.
- Never commit decompiled client code. Decompiled sources live in `re/`, which is
  gitignored. Describe protocol findings in your own words and cite the client type name.
- Never commit Wizards secrets (client id, client secret) or account tokens. Read them at
  runtime from the local installation or the user's environment.
- When probing the live service, send only read calls (for example
  `DeckGetDeckSummariesV3`). A write call needs explicit approval from the user.
- Never log tokens, passwords or session tickets.
- Commit messages: plain words, no arrows or check marks.

## Layout

- `proto/`: protobuf envelopes; `bun run gen` writes `src/gen/` (committed, never edited by hand).
- `src/protocol/`: framing, envelopes and the Front Door client.
- `src/auth/`: Wizards OAuth and refresh token storage.
- `src/arena/`: doorbell, session and deck calls.
- `src/mcp/`: MCP tools. `src/index.ts` is the stdio entry point, `src/cli/login.ts` the login.
- `test/`: mirrors `src/`; `test/support/fake-server.ts` fakes the Front Door.
- `docs/protocol.md`: protocol notes. Update it when a finding changes.
