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

The server pings; the client answers with a pong that repeats the 4 byte body.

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

| Command                  | Id  | Request                         |
| ------------------------ | --- | ------------------------------- |
| `DeckGetDeckSummariesV3` | 411 | `{}`                            |
| `DeckUpsertDeckV3`       | 412 | `{ Summary, Deck, ActionType }` |
| `DeckDeleteDeck`         | 403 | `{ DeckId }`                    |

Cards in a deck are Arena card ids (`grpId`) with a quantity.

## 7. Localized names

Precon and other server-made decks carry a localization key instead of a name, as
`?=?Loc/<key>` (for example `?=?Loc/Decks/Precon/Precon_EPP_GW`); descriptions can do
the same. The game resolves the key with its own localization database:
`MTGA_Data/Downloads/Raw/Raw_ClientLocalization_<hash>.mtga`, a SQLite file with a table
`Loc(Key, Bundle, enUS, ptBR, frFR, itIT, deDE, esES, jaJP, koKR)`. The hash changes on
client updates, so read the newest file.
