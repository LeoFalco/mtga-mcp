# mtga-mcp

An MCP server to read and edit your MTG Arena decks.

Unofficial and not affiliated with Wizards of the Coast. It talks to the Arena
servers the same way the game client does, which goes against the Arena terms of
service: use it on your own account at your own risk.

## Status

| Tool          | What it does                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `list_decks`  | Lists your own decks; `include_premade: true` adds the ones the game provides.                              |
| `get_deck`    | Shows the cards of one deck by zone, with names and Arena card ids (`grpId`).                               |
| `update_deck` | Adds, removes or sets cards and renames a deck. Previews unless `dry_run` is false.                         |
| `export_deck` | Writes a deck as text in MTG Arena's export format.                                                         |
| `import_deck` | Replaces a deck's cards with a list in that format. Previews unless `dry_run` is false.                     |
| `create_deck` | Creates a deck from a list in that format or as a copy of another deck. Previews unless `dry_run` is false. |
| `check_deck`  | Lists the cards you do not own enough copies of, the wildcards needed, and what breaks the format's rules.  |
| `delete_deck` | Deletes a deck after you confirm it by name. Previews unless `dry_run` is false; cannot be undone.          |

`list_decks` marks each deck with `premade` and counts the ones it left out in `hiddenPremade`.
Premade decks cannot be deleted, so `delete_deck` refuses them.
`delete_deck` also needs the deck's name typed back as confirmation; the tool cannot tell who
typed it, so keep your MCP client asking before destructive tools run. Every tool that writes
previews by default; pass `dry_run: false` to save. `update_deck` and
`import_deck` overwrite the deck on your account when they save. Saving does not check
format legality; run `check_deck` for that.
The server never takes over a session: while MTG Arena is open on the same
account, tools fail with a message asking you to close the game.

## Examples

Ask your agent in plain words; these are the tool calls it makes.

| Ask                                             | Tool call                                                                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| "Which decks do I have?"                        | `list_decks {}`                                                                                                                     |
| "What is in my Mono Black deck?"                | `get_deck {deck_id}`                                                                                                                |
| "Swap two Murder for two Infernal Grasp."       | `update_deck {deck_id, changes: [{action: "remove", card: "Murder", count: 2}, {action: "add", card: "Infernal Grasp", count: 2}]}` |
| "Copy this deck as text."                       | `export_deck {deck_id}`                                                                                                             |
| "Load this list from a website into that deck." | `import_deck {deck_id, text}`                                                                                                       |
| "Make a new Historic deck from this list."      | `create_deck {name, format: "Historic", text}`                                                                                      |
| "What am I missing to build it?"                | `check_deck {deck_id}`                                                                                                              |

The agent shows the preview first; once you agree it calls the same tool with `dry_run: false`.
A deck list looks like the game's export:

```text
About
Name Mono Black

Deck
4 Infernal Grasp (MID) 107
2 A-Hagra Constrictor (ZNR) 105
22 Swamp (M20) 269

Sideboard
2 Duress (ONE) 92
```

Set and number are optional. Without them the tool keeps the printing already in the deck, or
uses the newest, and lists each choice it made.

## Setup

1. Install [Bun](https://bun.sh) 1.5 and run `bun install`.
2. Create a `.env` file in the repository folder with the client credentials
   (`.env` is gitignored). They are embedded in the game client and are not
   distributed with this project; read them from your own installation:

   | Variable              | Required | Meaning                                             |
   | --------------------- | -------- | --------------------------------------------------- |
   | `MTGA_CLIENT_ID`      | yes      | Wizards account client id used by the game          |
   | `MTGA_CLIENT_SECRET`  | yes      | Wizards account client secret used by the game      |
   | `MTGA_DOORBELL_CODE`  | yes      | Production doorbell code used by the game           |
   | `MTGA_CLIENT_VERSION` | no       | Defaults to the version in the game's `Player.log`  |
   | `MTGA_MCP_HOME`       | no       | Where the session is stored (default `~/.mtga-mcp`) |
   | `MTGA_LANGUAGE`       | no       | Language of precon deck names (default `enUS`)      |
   | `MTGA_INSTALL_DIR`    | no       | Game folder, if not in one of the usual places      |

   Bun loads `.env` on its own when you run a script from the repository folder.
   Variables already set in the environment win over the file.

3. Log in once: `bun run login`. It asks for your Wizards e-mail and password and
   stores only the refresh token.
4. Register the server, for example in Claude Code. An MCP client starts the server
   from another folder, so point Bun at the `.env` with `--env-file`:

   ```sh
   claude mcp add mtga -s user -- \
     bun --env-file=/path/to/mtga-mcp/.env /path/to/mtga-mcp/src/index.ts
   ```

## Let your agent set it up

Paste this into Claude Code (or another coding agent) on the machine where MTG Arena
is installed:

```text
Set up the mtga-mcp MCP server (https://github.com/LeoFalco/mtga-mcp) for me.

1. Clone the repository if it is not on this machine yet, then run `bun install`
   in it. Install Bun 1.5 first if `bun --version` fails.
2. Find my MTG Arena installation. Usual places on Windows:
   - C:\Program Files\Wizards of the Coast\MTGA
   - C:\Program Files\Epic Games\MagicTheGathering
   - C:\Program Files (x86)\Steam\steamapps\common\MTGA
   The managed assemblies are in MTGA_Data\Managed.
3. Read three values from my own installation with a .NET decompiler (for example
   `dotnet tool install -g ilspycmd`), without printing them in the chat:
   - MTGA_CLIENT_ID and MTGA_CLIENT_SECRET: `accountSystemId` and
     `accountSystemSecret` of the hard-coded production environment in type
     `Wotc.Mtga.EnvironmentsInitialization` (Core.dll).
   - MTGA_DOORBELL_CODE: the production door code in type
     `Assets.Core.Code.Doorbell.Doorbell` (Core.dll).
   Do not write decompiled code into the repository.
4. Write those values to <repo>/.env (gitignored, never committed), then register
   the server for me:
   claude mcp add mtga -s user -- bun --env-file=<repo>/.env <repo>/src/index.ts
5. Ask me to run `bun run login` myself in the repository folder. Never ask for
   or type my password.
6. When I confirm the login, ask me to close MTG Arena, restart the session if the
   new tools are not loaded yet, and call `list_decks` to check that it works.
```

## How it works

See [docs/protocol.md](docs/protocol.md).

## Development

```sh
bun install
bun run gen     # regenerate src/gen from proto/
bun run check     # lint, type check and tests
bun run preflight # generated code up to date, then check (the pre-push hook runs it)
```

## Releases

Releases are automatic. After CI passes on `main`, the release workflow reads the commits since
the last `v*` tag: any `feat:` makes a minor release, otherwise any `fix:` or `perf:` makes a
patch release, and `docs:`, `chore:`, `ci:`, `test:` or `refactor:` alone make none. Before
1.0, a breaking change (`feat!:`) is also a minor release. It tags the commit and publishes a
GitHub release with generated notes. The git tag is the version; `package.json` keeps
`0.0.0` and is not updated. `bun scripts/release.ts` prints what the next release would be.

## License

MIT
