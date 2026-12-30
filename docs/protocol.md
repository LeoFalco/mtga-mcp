# Front Door protocol notes

What the game client does to reach the deck service, as far as this project needs it.

## 1. Account login

OAuth 2 against `https://api.platform.wizards.com/auth/oauth/token`, form encoded,
with the game's client id and secret as HTTP Basic credentials.

- `grant_type=password` with `username` and `password` on first login.
- `grant_type=refresh_token` afterwards. The refresh token rotates on every use,
  so the new one must be stored each time.

The response `access_token` is a JWT that the Front Door accepts as a session
ticket. The game keeps its own refresh token encrypted per process, so this project
logs in on its own.

## 2. Doorbell

`POST https://doorbellprod.w2.mtgarena.com/api/v2/ring` with JSON
`{ code, environment: "Prod", clientVersion, platform, playerId }`, where
`clientVersion` has three components (for example `2026.66.20`). The response
`fdURI` (`tcp://host:port`) is the Front Door server to use. Older responses
spelled the key `FdURI`; read both.

## 3. Transport

TLS over TCP. Every message has a 6 byte little-endian header:

| Bytes | Meaning                                                                                |
| ----- | -------------------------------------------------------------------------------------- |
| 1     | Version, 4 for current clients (1 and 3 are still readable)                            |
| 1     | Low nibble: type (1 message, 2 ping, 3 pong). High nibble: format (1 JSON, 2 protobuf) |
| 4     | Body length                                                                            |

The server pings; the client answers with a pong that repeats the 4 byte body. The game
reads every message body as a protobuf `Response` whatever its format bits say
(`FrontDoorConnectionAWS.OnMsgReceived` drops them), so this server does the same.

## 4. Envelopes

Requests are a protobuf `Cmd` and replies a protobuf `Response`; see
[`proto/envelope.proto`](../proto/envelope.proto). Both carry a GUID transaction
id that pairs a reply with its request. The request body itself is JSON in
`json_payload`; replies may set `compressed`, meaning the JSON is gzipped; the gzip data comes after a
4 byte little-endian uncompressed length. Replies
with an unknown transaction id are push notifications.

## 5. Session

The first command is `Authenticate` with
`{ ClientVersion, Token, PlatformId: "Windows", AcceptedPolicy }`. The reply has
`Attached` and `PlayerConditions` bit flags: 1 client version incompatible,
2 data version incompatible, 4 queued, 8 other session attached, 16 policy update
required. On flag 8 the game sends `Attach` with `OverrideOtherAttach`, which
disconnects the other session; this project stops instead.

## 6. Decks

All deck calls carry JSON. The game's `AwsDeckServiceWrapper` uses these:

| Command                  | Id  | Request                         | Reply                  |
| ------------------------ | --- | ------------------------------- | ---------------------- |
| `DeckGetDeck`            | 400 | `{ DeckId }`                    | deck body              |
| `DeckGetDeckSummariesV3` | 411 | `{}`                            | `{ Summaries: [...] }` |
| `DeckUpsertDeckV3`       | 412 | `{ Summary, Deck, ActionType }` | the saved summary      |
| `DeckDeleteDeck`         | 403 | `{ DeckId }`                    | `"Success"`            |

A deck body has `MainDeck`, `Sideboard`, `CommandZone` and `Companions`, each a list of
`{ cardId, quantity }` where `cardId` is the Arena card id (`grpId`), plus `CardSkins`
(`{ GrpId, CCV }`).

A summary has `DeckId`, `Name`, `Description`, `DeckTileId`, `DeckArtId`,
`PreferredCosmetics` and `Attributes`, a list of `{ name, value }` pairs such as `Format`,
`Version` and `LastUpdated`; date values are JSON strings inside the string.

Upsert replaces the whole deck: the summary and the full body. With the `DeckId` of an
existing deck it updates it; `ActionType` is sent as a string (`"Updated"`,
`"CreatedNew"`, `"Imported"`, ...). This project starts from what the server returned and
changes only the cards and the name, so fields it does not know are kept.

Card names live in the client's card database,
`MTGA_Data/Downloads/Raw/Raw_CardDatabase_<hash>.mtga` (SQLite): `Cards.GrpId` gives a
`TitleId`, looked up in `Localizations_<language>(LocId, Formatted, Loc)`. `Formatted` 1 is
the display name and 2 the same name without accents. A name usually has several printings
(`ExpansionCode`, `CollectorNumber`), each with its own `grpId`.

### Creating a deck

The game creates a deck with the same `Deck_UpsertDeckV3` call and a new random `DeckId`.
`ActionType` says where the deck came from: `CreatedNew`, `Imported`, `Cloned`,
`CopyLimited`, `PreconCopied`, `Exported` or `Updated` (`Wizards.Arena.Enums.Deck.DeckActionType`,
sent by name). Its deck builder (`DeckServiceWrapperHelpers.ToAwsModel`) writes these summary
attributes: `Version` (`"11"`), `TileID` (the tile card's grpId as JSON), `LastPlayed` and
`LastUpdated` (JSON date strings; `"0001-01-01T00:00:00"` for never), `IsFavorite` and
`Format`, plus `Description`, `DeckTileId`, `DeckArtId` and `PreferredCosmetics`. Format
names the deck manager files decks under: Standard, Alchemy, Explorer, Historic and Timeless,
each also as `Traditional<name>` for best of three, plus Brawl and HistoricBrawl.

### Deck lists as text

The game's importer (`DeckImportParser`) reads one card per line, `<count> <name>`
optionally followed by `(<set>) <collector number>`. A line that matches a section header
switches section; headers are the localized labels of `MainNav/DeckBuilder/Deck_Label`,
`Sideboard_Label`, `Commander`, `Companion` and `MainNav/DeckImporter/Metadata` (in English:
Deck, Sideboard, Commander, Companion, About). Without headers, each block after a blank line
goes to the next of main deck, sideboard and command zone. The About section holds
`Name <deck name>`.

## Collection

`Card_GetAllCards` (551) returns the player's cards. The game sends `{"CacheVersion": <int>}`
(`AwsInventoryServiceWrapper.GetPlayerCards`); -1 returns the whole collection as
`{"cacheVersion": <int>, "cards": {"<grpId>": <copies>, ...}}`. The deck builder counts copies
by card title (`TitleId` in the card database), so any printing counts, and `Rarity` follows
the client's `CardRarity`: 1 basic land, 2 common, 3 uncommon, 4 rare, 5 mythic.

Wildcard balances are not in any plain read call found so far: they arrive with `StartHook`
(1), the call the game makes when a session starts, and in inventory update messages.
`Currency_GetCurrencies` (800) returns gold, gems and tokens only.

## Deleting a deck

`Deck_DeleteDeck` (403) takes `{"DeckId": "<guid>"}` and answers with the plain text
`Success` in `json_payload`, not JSON (the client reads it with
`StringUtils.DeserializeString` and compares it case-insensitively). There is no undo.

### Premade decks

The deck list also holds decks the game provides (starter, event and pro player decks). Their
summaries carry `IsNetDeck: true` and a `NetDeckFolderId`; the player's own decks have neither
field. The client opens them read-only (`DeckManagerController`) and leaves them out of the
deck limit (`DecksManager`). Deleting one answers `Success`, but the deck stays in the list.

## Formats

`GetFormats` (6) takes an empty request and, unlike the deck calls, answers with a protobuf
payload (`GetFormatsResponse`); [`proto/formats.proto`](../proto/formats.proto) describes the
fields this server reads. Each format (`FormatConfigInfo`) has a name, a type (3 is
constructed), legal set codes, banned, suspended and allowed card titles, per-title quotas, a
card count rule (0 up to 4 copies, 1 singleton, 2 unrestricted), zone size quotas and whether
it uses Alchemy (rebalanced) cards.

The client works out legal titles from the local card database
(`SqlDirectDatabaseUtilities.GetTitleIdsLegalForFormatData`): every basic land, plus primary
printings whose `ExpansionCode` is in the legal sets, rebalanced versions only when the format
uses them, and only commons for Pauper or up to uncommons for Artisan formats (matched by
name). Allowed titles are added and banned and suspended titles removed.

## 7. Localized names

Precon and other server-made decks carry a localization key instead of a name, as
`?=?Loc/<key>` (for example `?=?Loc/Decks/Precon/Precon_EPP_GW`); descriptions can do
the same. The game resolves the key with its own localization database:
`MTGA_Data/Downloads/Raw/Raw_ClientLocalization_<hash>.mtga`, a SQLite file with a table
`Loc(Key, Bundle, enUS, ptBR, frFR, itIT, deDE, esES, jaJP, koKR)`. The hash changes on
client updates, so read the newest file.
