# mtga-mcp

An MCP server to read and edit your MTG Arena decks.

Unofficial and not affiliated with Wizards of the Coast. It talks to the Arena
servers the same way the game client does, which goes against the Arena terms of
service: use it on your own account at your own risk.

## Status

| Tool         | What it does                                 |
| ------------ | -------------------------------------------- |
| `list_decks` | Lists the decks saved in your Arena account. |

Editing decks comes next.

The server never takes over a session: while MTG Arena is open on the same
account, tools fail with a message asking you to close the game.

## Setup

1. Install [Bun](https://bun.sh) 1.5 and run `bun install`.
2. Set the client credentials. They are embedded in the game client and are not
   distributed with this project; read them from your own installation:

   | Variable              | Required | Meaning                                             |
   | --------------------- | -------- | --------------------------------------------------- |
   | `MTGA_CLIENT_ID`      | yes      | Wizards account client id used by the game          |
   | `MTGA_CLIENT_SECRET`  | yes      | Wizards account client secret used by the game      |
   | `MTGA_DOORBELL_CODE`  | yes      | Production doorbell code used by the game           |
   | `MTGA_CLIENT_VERSION` | no       | Defaults to the version in the game's `Player.log`  |
   | `MTGA_MCP_HOME`       | no       | Where the session is stored (default `~/.mtga-mcp`) |

3. Log in once: `bun run login`. It asks for your Wizards e-mail and password and
   stores only the refresh token.
4. Register the server, for example in Claude Code:

   ```sh
   claude mcp add mtga -e MTGA_CLIENT_ID=... -e MTGA_CLIENT_SECRET=... \
     -e MTGA_DOORBELL_CODE=... -- bun /path/to/mtga-mcp/src/index.ts
   ```

## How it works

See [docs/protocol.md](docs/protocol.md).

## Development

```sh
bun install
bun run gen     # regenerate src/gen from proto/
bun run check   # lint, type check and tests
```

## License

MIT
