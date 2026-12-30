import { type CardCatalog, type CardPrinting, RARITIES } from "./cards";
import {
  applyChanges,
  type CardChange,
  type DeckBody,
  DeckEditError,
  ZONE_NAMES,
  ZONES,
  type ZoneDiff,
  type ZoneName,
  zoneCards,
} from "./deck-edit";
import {
  type DeckLine,
  type ExportCard,
  formatDeckText,
  parseDeckText,
  sectionHeaders,
} from "./deck-text";
import {
  type DeckSummary,
  deleteDeck,
  getDeck,
  isPremade,
  listDecks,
  newDeckSummary,
  type RawDeck,
  type Requester,
  saveDeck,
} from "./decks";
import { CONSTRUCTED, type FormatConfig, maxCopies } from "./formats";
import { localizeText, type Translate } from "./localization";

export interface DeckCardView {
  readonly grpId: number;
  readonly name: string | undefined;
  readonly quantity: number;
}

export interface DeckView {
  readonly id: string;
  readonly name: string;
  readonly format: string | undefined;
  readonly zones: Record<ZoneName, DeckCardView[]>;
}

/** A change as the tools receive it: the card by grpId or by name, optionally narrowed. */
export interface CardChangeInput {
  readonly action: CardChange["action"];
  readonly card: string | number;
  readonly count: number;
  readonly zone?: ZoneName;
  readonly set?: string;
  readonly collectorNumber?: string;
}

export interface UpdateDeckInput {
  readonly changes: readonly CardChangeInput[];
  readonly name?: string;
  /** Preview only; nothing is sent to the server. Defaults to true. */
  readonly dryRun?: boolean;
}

export interface DeckChangeView {
  readonly zone: ZoneName;
  readonly grpId: number;
  readonly name: string | undefined;
  readonly before: number;
  readonly after: number;
}

export interface UpdateDeckResult {
  readonly saved: boolean;
  readonly renamed: { readonly from: string; readonly to: string } | undefined;
  readonly changes: DeckChangeView[];
  readonly deck: DeckView;
  /** Set when the save worked but reading the deck back did not. */
  readonly note?: string;
}

export interface DeckContext {
  readonly client: Requester;
  readonly catalog: CardCatalog;
  readonly translate: Translate;
}

export async function viewDeck(context: DeckContext, deckId: string): Promise<DeckView> {
  return toView(await getDeck(context.client, deckId), context);
}

/**
 * Applies card changes and an optional new name to a deck. With dryRun (the default) it only
 * returns the result; otherwise it saves the deck and returns what the server now holds.
 */
export async function updateDeck(
  context: DeckContext,
  deckId: string,
  input: UpdateDeckInput,
): Promise<UpdateDeckResult> {
  const deck = await getDeck(context.client, deckId);
  const changes = input.changes.map((change) => resolveChange(change, deck.body, context.catalog));
  return edit(context, deckId, deck, changes, input.name, input.dryRun ?? true);
}

export interface ImportDeckInput {
  readonly text: string;
  readonly name?: string;
  /** Preview only; nothing is sent to the server. Defaults to true. */
  readonly dryRun?: boolean;
}

/** A line that did not name one exact printing, and the printing chosen for it. */
export interface PickedPrinting {
  readonly line: number;
  readonly grpId: number;
  readonly name: string;
  readonly set: string;
  readonly collectorNumber: string;
  /** Set and number from the text that matched no printing, when there were any. */
  readonly requested?: string;
}

export interface ImportDeckResult extends UpdateDeckResult {
  readonly picked: PickedPrinting[];
  /** Cards the local card database does not know; the import leaves them in the deck. */
  readonly keptUnknown: number[];
}

/**
 * Replaces every zone of a deck with a deck list in the game's text format. Zones the text
 * leaves out end up empty, except for cards the local card database does not know, which
 * the text cannot name. The About section's Name renames the deck unless input.name is
 * given. Any line that cannot be read or matched stops the import.
 */
export async function importDeck(
  context: DeckContext,
  deckId: string,
  input: ImportDeckInput,
): Promise<ImportDeckResult> {
  const deck = await getDeck(context.client, deckId);
  const { wanted, picked, name: textName } = readDeckText(input.text, cardsIn(deck.body), context);
  const changes: CardChange[] = [];
  const keptUnknown: number[] = [];
  for (const zone of ZONE_NAMES) {
    const target = wanted.get(zone) ?? new Map<number, number>();
    for (const grpId of zoneCards(deck.body, zone).keys()) {
      if (target.has(grpId)) continue;
      if (context.catalog.nameOf(grpId) === undefined) keptUnknown.push(grpId);
      else changes.push({ action: "set", grpId, count: 0, zone });
    }
    for (const [grpId, count] of target) changes.push({ action: "set", grpId, count, zone });
  }
  const name = input.name ?? textName;
  const result = await edit(context, deckId, deck, changes, name, input.dryRun ?? true);
  return { ...result, picked, keptUnknown };
}

export interface MissingCard {
  readonly grpId: number;
  readonly name: string | undefined;
  readonly rarity: string;
  /** Copies across every zone of the deck. */
  readonly needed: number;
  /** Copies owned of any printing of the card. */
  readonly owned: number;
  readonly missing: number;
}

export interface DeckCheck {
  readonly complete: boolean;
  readonly missing: MissingCard[];
  /** Wildcards needed to craft the missing copies, by rarity. */
  readonly wildcards: { common: number; uncommon: number; rare: number; mythic: number };
  /** Cards the local card database does not know, so they could not be checked. */
  readonly unchecked: number[];
  readonly legality: Legality;
  readonly note?: string;
}

export interface LegalityProblem {
  readonly kind:
    | "banned"
    | "not_in_format"
    | "too_many_copies"
    | "deck_size"
    | "commander"
    | "sideboard";
  readonly grpId?: number;
  readonly name?: string;
  readonly detail: string;
}

export interface Legality {
  /** The deck's format, as saved on the deck. */
  readonly format: string | undefined;
  /** False when the format is unknown or not constructed; problems is empty then. */
  readonly checked: boolean;
  readonly legal: boolean;
  readonly problems: LegalityProblem[];
  /** Parts that could not be checked; legal stays false while there are any. */
  readonly notes: string[];
  readonly reason?: string;
}

/** A full playset; owning it also covers cards a deck may hold any number of, as in the game. */
const PLAYSET = 4;

interface TitleNeed {
  grpId: number;
  rarity: number;
  zones: Record<ZoneName, number>;
}

/**
 * Compares a deck with the player's collection the way the game's deck builder does: copies
 * count by card title, so any printing will do, and basic lands are never missing. The
 * companion also sits in the sideboard, so it is counted once. Format legality and deck size
 * are not checked.
 */
export interface CheckSources {
  readonly collection: (client: Requester) => Promise<Map<number, number>>;
  readonly formats: (client: Requester) => Promise<FormatConfig[]>;
}

export async function checkDeck(
  context: DeckContext,
  deckId: string,
  sources: CheckSources,
): Promise<DeckCheck> {
  const deck = await getDeck(context.client, deckId);
  const collection = sources.collection;
  const formats = await sources
    .formats(context.client)
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  const legality = checkLegality(context, deck, formats);
  const ownedCards = await collection(context.client);
  const ownedByTitle = new Map<number, number>();
  let ownedUnknown = 0;
  for (const [grpId, count] of ownedCards) {
    const titleId = context.catalog.details(grpId)?.titleId;
    if (typeof titleId === "number") {
      ownedByTitle.set(titleId, (ownedByTitle.get(titleId) ?? 0) + count);
    } else ownedUnknown++;
  }
  const needs = new Map<number, TitleNeed>();
  const unchecked: number[] = [];
  for (const zone of ZONE_NAMES) {
    for (const [grpId, count] of zoneCards(deck.body, zone)) {
      const details = context.catalog.details(grpId);
      if (!details || typeof details.titleId !== "number") {
        if (!unchecked.includes(grpId)) unchecked.push(grpId);
        continue;
      }
      if (details.rarity === 1) continue;
      let need = needs.get(details.titleId);
      if (!need) {
        need = {
          grpId,
          rarity: details.rarity,
          zones: { main: 0, sideboard: 0, command: 0, companion: 0 },
        };
        needs.set(details.titleId, need);
      }
      // The cheapest wildcard that crafts a printing the deck uses.
      if (details.rarity < need.rarity) {
        need.rarity = details.rarity;
        need.grpId = grpId;
      }
      need.zones[zone] += count;
    }
  }
  const missing: MissingCard[] = [];
  const wildcards = { common: 0, uncommon: 0, rare: 0, mythic: 0 };
  for (const [titleId, need] of needs) {
    const { main, sideboard, command, companion } = need.zones;
    const count = main + command + Math.max(sideboard, companion);
    const owned = ownedByTitle.get(titleId) ?? 0;
    const short = owned >= PLAYSET ? 0 : Math.max(0, count - owned);
    if (short === 0) continue;
    const rarity = RARITIES[need.rarity as keyof typeof RARITIES] ?? "unknown";
    if (rarity in wildcards) wildcards[rarity as keyof typeof wildcards] += short;
    missing.push({
      grpId: need.grpId,
      name: context.catalog.nameOf(need.grpId),
      rarity,
      needed: count,
      owned,
      missing: short,
    });
  }
  const note =
    ownedUnknown > 0 && missing.length > 0
      ? `The collection has ${ownedUnknown} cards the local card database does not know (the game may need an update), so some cards listed as missing may be owned.`
      : undefined;
  return {
    complete: missing.length === 0 && unchecked.length === 0,
    missing,
    wildcards,
    unchecked,
    legality,
    ...(note ? { note } : {}),
  };
}

/**
 * Checks a deck against its format the way the game's deck builder does: banned and suspended
 * cards, cards outside the format's sets (unless the format allows them by name), copies per
 * card, commander rules and the size of each zone. Basic lands are always legal and unlimited.
 */
function checkLegality(
  context: DeckContext,
  deck: RawDeck,
  formats: FormatConfig[] | Error,
): Legality {
  const name = formatOf((deck.summary as { Attributes?: unknown }).Attributes);
  const skip = (reason: string): Legality => ({
    format: name,
    checked: false,
    legal: false,
    problems: [],
    notes: [],
    reason,
  });
  if (formats instanceof Error) return skip(`Could not read the formats: ${formats.message}`);
  const format = formats.find((item) => item.name === name);
  if (!name) return skip("The deck has no format");
  if (!format) return skip(`The server has no format named "${name}"`);
  if (format.formatType !== CONSTRUCTED) return skip(`"${name}" is not a constructed format`);
  const notes: string[] = [];
  const banned = new Set([...format.bannedTitleIds, ...format.suspendedTitleIds]);
  const legal = context.catalog.legalTitles(format.legalSets, {
    rebalanced: format.useRebalancedCards,
    pauper: /pauper/i.test(format.name),
    artisan: /artisan/i.test(format.name),
  });
  if (!legal)
    notes.push(
      "The local card database could not list the format's legal cards; sets were not checked.",
    );
  for (const titleId of format.allowedTitleIds) legal?.add(titleId);
  const problems: LegalityProblem[] = [];
  const cards = new Map<
    number,
    { grpId: number; deckLimit: number; zones: Record<ZoneName, number> }
  >();
  const unknown: number[] = [];
  for (const zone of ZONE_NAMES) {
    for (const [grpId, count] of zoneCards(deck.body, zone)) {
      const details = context.catalog.details(grpId);
      if (!details) {
        if (!unknown.includes(grpId)) unknown.push(grpId);
        continue;
      }
      if (details.rarity === 1) continue;
      let entry = cards.get(details.titleId);
      if (!entry) {
        entry = {
          grpId,
          deckLimit: details.deckLimit,
          zones: { main: 0, sideboard: 0, command: 0, companion: 0 },
        };
        cards.set(details.titleId, entry);
      }
      entry.zones[zone] += count;
    }
  }
  if (unknown.length > 0) {
    notes.push(
      `The local card database does not know these cards, so they were not checked: ${unknown.join(", ")}`,
    );
  }
  const label = (grpId: number) => context.catalog.nameOf(grpId) ?? String(grpId);
  const companions = new Set<number>();
  for (const [titleId, { zones }] of cards) if (zones.companion > 0) companions.add(titleId);
  for (const [titleId, { grpId, deckLimit, zones }] of cards) {
    const card = { grpId, name: label(grpId) };
    if (banned.has(titleId)) {
      problems.push({ kind: "banned", ...card, detail: `banned in ${format.name}` });
    } else if (legal && !legal.has(titleId)) {
      problems.push({ kind: "not_in_format", ...card, detail: `not legal in ${format.name}` });
    }
    const limit =
      deckLimit > 0 ? deckLimit : (format.individualCardQuotas[titleId]?.max ?? maxCopies(format));
    const count = zones.main + zones.command + Math.max(zones.sideboard, zones.companion);
    if (count > limit) {
      problems.push({
        kind: "too_many_copies",
        ...card,
        detail: `${count} copies, ${format.name} allows ${limit}`,
      });
    }
    if (zones.command > 0) {
      if (format.bannedAsCommanderTitleIds.includes(titleId)) {
        problems.push({
          kind: "commander",
          ...card,
          detail: `banned as commander in ${format.name}`,
        });
      } else if (
        format.allowedCommanderTitleIds.length > 0 &&
        !format.allowedCommanderTitleIds.includes(titleId)
      ) {
        problems.push({
          kind: "commander",
          ...card,
          detail: `not an allowed commander in ${format.name}`,
        });
      }
    }
    // FormatSideboardBehavior 1: the sideboard may only hold the companion.
    if (format.sideboardBehavior === 1 && zones.sideboard > 0 && !companions.has(titleId)) {
      problems.push({
        kind: "sideboard",
        ...card,
        detail: `${format.name} allows only the companion in the sideboard`,
      });
    }
  }
  const total = (zone: ZoneName) =>
    [...zoneCards(deck.body, zone).values()].reduce((a, b) => a + b, 0);
  const sizes: [string, number, { min: number; max: number } | undefined][] = [
    ["main deck", total("main"), format.mainDeckQuota],
    ["sideboard", total("sideboard"), format.sideBoardQuota],
    ["command zone", total("command"), format.commandZoneQuota],
  ];
  for (const [zone, count, quota] of sizes) {
    if (!quota) continue;
    if (count < quota.min || count > quota.max) {
      const range = quota.min === quota.max ? `${quota.min}` : `${quota.min} to ${quota.max}`;
      problems.push({
        kind: "deck_size",
        detail: `${zone} has ${count} cards, ${format.name} needs ${range}`,
      });
    }
  }
  return {
    format: name,
    checked: true,
    legal: problems.length === 0 && notes.length === 0,
    problems,
    notes,
  };
}

export interface DeleteDeckInput {
  /** The deck's name exactly as shown, typed by the user to confirm. Required to delete. */
  readonly confirmName?: string;
  /** Preview only; nothing is sent to the server. Defaults to true. */
  readonly dryRun?: boolean;
}

export interface DeleteDeckResult {
  readonly deleted: boolean;
  readonly deck: DeckView;
  readonly note?: string;
}

/**
 * Deletes a deck, which cannot be undone. With dryRun (the default) it only shows the deck.
 * Deleting needs confirmName to match the deck's name exactly (its stored or displayed form),
 * so the user has to name the deck they mean. Afterwards it checks the deck is gone.
 */
export async function deleteDeckById(
  context: DeckContext,
  deckId: string,
  input: DeleteDeckInput,
): Promise<DeleteDeckResult> {
  const deck = await getDeck(context.client, deckId);
  // The server answers "Success" for these but keeps the deck.
  if (isPremade(deck.summary)) {
    throw new DeckEditError(
      "Nothing was deleted: this is a premade deck the game provides, and it cannot be deleted",
    );
  }
  const view = toView(deck, context);
  if (input.dryRun ?? true) {
    return {
      deleted: false,
      deck: view,
      note: "Nothing was deleted. Deleting cannot be undone: show the user this deck, ask them to confirm by typing its name, and pass what they typed as confirm_name with dry_run false. A deck with no name is confirmed by its id.",
    };
  }
  // Use the id as the server stores it; the lookup ignored case.
  const storedId = String(deck.summary["DeckId"] ?? deckId);
  const accepted = [view.name.trim(), String(deck.summary["Name"] ?? "").trim()].filter(Boolean);
  if (accepted.length === 0) accepted.push(storedId);
  const typed = input.confirmName?.trim();
  if (!typed || !accepted.includes(typed)) {
    throw new DeckEditError(
      "Nothing was deleted: confirm_name must be the deck's name exactly as the user typed it",
    );
  }
  await deleteDeck(context.client, storedId);
  const wanted = storedId.toLowerCase();
  const still = (await listDecks(context.client).catch(() => undefined))?.some(
    (item) => item.id.toLowerCase() === wanted,
  );
  if (still) {
    return {
      deleted: false,
      deck: view,
      note: "The server answered the delete, but the deck is still in the list. Check in the game before trying again.",
    };
  }
  return {
    deleted: true,
    deck: view,
    ...(still === undefined
      ? { note: "Deleted. Reading the deck list back failed, so this could not be confirmed." }
      : {}),
  };
}

/** Formats the game files a new deck under, as the deck manager's filters list them. */
export const DECK_FORMATS = [
  "Standard",
  "TraditionalStandard",
  "Alchemy",
  "TraditionalAlchemy",
  "Explorer",
  "TraditionalExplorer",
  "Historic",
  "TraditionalHistoric",
  "Timeless",
  "TraditionalTimeless",
  "Brawl",
  "HistoricBrawl",
] as const;

export interface CreateDeckInput {
  readonly name: string;
  readonly format: string;
  /** A deck list in the game's text format; give this or copyFrom. */
  readonly text?: string;
  /** Id of a deck to copy cards, card styles and cosmetics from. */
  readonly copyFrom?: string;
  /** Preview only; nothing is sent to the server. Defaults to true. */
  readonly dryRun?: boolean;
}

export interface CreateDeckResult {
  readonly saved: boolean;
  readonly deck: DeckView;
  readonly picked: PickedPrinting[];
  readonly note?: string;
}

/**
 * Creates a deck from a text list or as a copy of another deck, with a new id. Refuses a name
 * another deck already has, so a retried call cannot create the deck twice.
 */
export async function createDeck(
  context: DeckContext,
  input: CreateDeckInput,
  newId: () => string = () => crypto.randomUUID(),
): Promise<CreateDeckResult> {
  const name = input.name.trim();
  if (!name) throw new DeckEditError("The deck name cannot be empty");
  if ((input.text === undefined) === (input.copyFrom === undefined)) {
    throw new DeckEditError("Give either text or copy_from");
  }
  const key = nameKey(name);
  const taken = (await listDecks(context.client)).some((deck) =>
    [deck.name, localizeText(deck.name, context.translate)].some((other) => nameKey(other) === key),
  );
  if (taken) throw new DeckEditError(`A deck named "${name}" already exists`);
  let body: DeckBody;
  let base: Record<string, unknown> | undefined;
  let picked: PickedPrinting[] = [];
  if (input.copyFrom !== undefined) {
    const source = await getDeck(context.client, input.copyFrom);
    body = JSON.parse(JSON.stringify(source.body)) as DeckBody;
    base = source.summary;
  } else {
    const read = readDeckText(input.text ?? "", new Set(), context);
    picked = read.picked;
    body = { CardSkins: [] };
    for (const zone of ZONE_NAMES) {
      body[ZONES[zone]] = [...(read.wanted.get(zone) ?? [])].map(([cardId, quantity]) => ({
        cardId,
        quantity,
      }));
    }
  }
  const cards = ZONE_NAMES.flatMap((zone) => [...zoneCards(body, zone).keys()]);
  if (cards.length === 0) throw new DeckEditError("The deck to copy has no cards");
  // A copy keeps the source's tile; otherwise the first commander or main deck card, as the game.
  const baseTile = base?.["DeckTileId"];
  const tileId =
    typeof baseTile === "number" && baseTile > 0
      ? baseTile
      : ([...zoneCards(body, "command").keys()][0] ??
        [...zoneCards(body, "main").keys()][0] ??
        cards[0] ??
        0);
  const deckId = newId();
  const deck: RawDeck = {
    summary: newDeckSummary({
      deckId,
      name,
      format: input.format,
      tileId,
      ...(base ? { base } : {}),
    }),
    body,
  };
  if (input.dryRun ?? true) return { saved: false, deck: toView(deck, context), picked };
  await saveDeck(context.client, deck, new Date(), base ? "Cloned" : "Imported");
  try {
    return { saved: true, deck: toView(await getDeck(context.client, deckId), context), picked };
  } catch {
    const note = "Saved. Reading the deck back failed, so this shows the deck as sent.";
    return { saved: true, deck: toView(deck, context), picked, note };
  }
}

/** Compares deck names the way people read them: case, accents form and spacing aside. */
function nameKey(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Reads a deck list into cards per zone; any line it cannot read or match stops it. */
function readDeckText(
  text: string,
  inDeck: ReadonlySet<number>,
  context: DeckContext,
): {
  wanted: Map<ZoneName, Map<number, number>>;
  picked: PickedPrinting[];
  name: string | undefined;
} {
  const parsed = parseDeckText(text, sectionHeaders(context.translate));
  const problems = parsed.invalid.map((item) => `line ${item.line}: cannot read "${item.text}"`);
  const picked: PickedPrinting[] = [];
  const wanted = new Map<ZoneName, Map<number, number>>();
  for (const zone of ZONE_NAMES) {
    const cards = new Map<number, number>();
    for (const line of parsed.zones[zone]) {
      const choice = pickPrinting(line, inDeck, context.catalog);
      if (typeof choice === "string") {
        problems.push(`line ${line.line}: ${choice}`);
        continue;
      }
      if (choice.picked) {
        const requested = choice.exact
          ? undefined
          : [line.set, line.collectorNumber].filter(Boolean).join(" ");
        picked.push({ line: line.line, ...choice.printing, ...(requested ? { requested } : {}) });
      }
      cards.set(choice.printing.grpId, (cards.get(choice.printing.grpId) ?? 0) + line.count);
    }
    wanted.set(zone, cards);
  }
  if (problems.length > 0) {
    throw new DeckEditError(`Nothing was saved. ${problems.slice(0, 20).join("; ")}`);
  }
  if ([...wanted.values()].every((cards) => cards.size === 0)) {
    throw new DeckEditError("The text has no cards");
  }
  return { wanted, picked, name: parsed.name };
}

/** The deck as text in the game's export format, plus cards the catalog does not know. */
export async function exportDeck(
  context: DeckContext,
  deckId: string,
): Promise<{ readonly text: string; readonly unknownCards: number[] }> {
  const deck = await getDeck(context.client, deckId);
  const view = toView(deck, context);
  const unknownCards: number[] = [];
  const zones = {} as Record<ZoneName, ExportCard[]>;
  for (const zone of ZONE_NAMES) {
    zones[zone] = [];
    for (const card of view.zones[zone]) {
      const printing = context.catalog.printing(card.grpId);
      if (!printing) {
        unknownCards.push(card.grpId);
        continue;
      }
      zones[zone].push({ quantity: card.quantity, ...printing });
    }
  }
  return { text: formatDeckText(view.name, zones), unknownCards };
}

/**
 * Chooses the printing for one line. Like the game, set and number narrow the choice when
 * they match and are otherwise ignored (lists from other sites use other set codes). Among
 * what is left, a printing already in the deck wins, then the newest. Any choice that the
 * text did not pin down exactly is reported back as picked.
 */
function pickPrinting(
  line: DeckLine,
  inDeck: ReadonlySet<number>,
  catalog: CardCatalog,
): { printing: CardPrinting; picked: boolean; exact: boolean } | string {
  const all = catalog.printings(line.name);
  if (all.length === 0) return `no card named "${line.name}"`;
  const same = (a: string, b: string | undefined) => !b || a.toLowerCase() === b.toLowerCase();
  const exact = all.filter(
    (p) => same(p.set, line.set) && same(p.collectorNumber, line.collectorNumber),
  );
  const inSet = all.filter((p) => same(p.set, line.set));
  // Same number under another set code, as with DOM in lists and DAR in the game.
  const sameNumber = line.collectorNumber
    ? all.filter((p) => same(p.collectorNumber, line.collectorNumber))
    : [];
  const matches = [exact, inSet, sameNumber, all].find((list) => list.length > 0) ?? all;
  const newest = matches.reduce((best, p) => (best.grpId > p.grpId ? best : p));
  const chosen = matches.find((p) => inDeck.has(p.grpId)) ?? newest;
  return {
    printing: chosen,
    picked: matches.length > 1 || exact.length === 0,
    exact: exact.length > 0,
  };
}

function cardsIn(body: DeckBody): Set<number> {
  return new Set(ZONE_NAMES.flatMap((zone) => [...zoneCards(body, zone).keys()]));
}

async function edit(
  context: DeckContext,
  deckId: string,
  deck: RawDeck,
  changes: readonly CardChange[],
  name: string | undefined,
  dryRun: boolean,
): Promise<UpdateDeckResult> {
  const { body, diff } = applyChanges(deck.body, changes);
  const oldName = String(deck.summary["Name"] ?? "");
  const newName = name?.trim();
  if (name !== undefined && !newName) throw new DeckEditError("The deck name cannot be empty");
  // A localized deck stores a key; its display name, as export_deck writes it, is no rename.
  const sameName = newName === oldName || newName === localizeText(oldName, context.translate);
  const renamed = newName && !sameName ? { from: oldName, to: newName } : undefined;
  if (diff.length === 0 && !renamed) {
    throw new DeckEditError("These changes leave the deck as it is");
  }
  const edited: RawDeck = {
    summary: renamed ? { ...deck.summary, Name: renamed.to } : deck.summary,
    body,
  };
  let after = edited;
  let note: string | undefined;
  if (!dryRun) {
    await saveDeck(context.client, edited);
    // The deck is saved now; a failed read-back must not look like a failed save, or a retry
    // would apply the changes twice.
    try {
      after = await getDeck(context.client, deckId);
    } catch {
      note = "Saved. Reading the deck back failed, so this shows the deck as sent.";
    }
  }
  return {
    ...(note ? { note } : {}),
    saved: !dryRun,
    renamed: renamed && {
      from: localizeText(renamed.from, context.translate),
      to: renamed.to,
    },
    changes: diff.map((item) => describe(item, context.catalog)),
    deck: toView(after, context),
  };
}

function describe(item: ZoneDiff, catalog: CardCatalog): DeckChangeView {
  return { ...item, name: catalog.nameOf(item.grpId) };
}

function resolveChange(input: CardChangeInput, body: DeckBody, catalog: CardCatalog): CardChange {
  const zone = input.zone ?? "main";
  if (!ZONE_NAMES.includes(zone)) throw new DeckEditError(`Unknown zone ${zone}`);
  return {
    action: input.action,
    count: input.count,
    zone,
    grpId: resolveCard(input, body, catalog),
  };
}

/**
 * A number is a grpId. A name picks the printing already in the deck, or the only printing
 * left after the optional set and collector number; anything else asks the caller to choose.
 */
function resolveCard(input: CardChangeInput, body: DeckBody, catalog: CardCatalog): number {
  if (typeof input.card === "number") {
    if (!Number.isInteger(input.card) || input.card <= 0) {
      throw new DeckEditError(`Invalid grpId ${input.card}`);
    }
    return input.card;
  }
  const all = catalog.printings(input.card);
  if (all.length === 0) {
    throw new DeckEditError(
      `No card named "${input.card}" in the local card database. Check the name or pass its grpId.`,
    );
  }
  const narrowed = all.filter(
    (printing) =>
      (!input.set || printing.set.toLowerCase() === input.set.toLowerCase()) &&
      (!input.collectorNumber || printing.collectorNumber === input.collectorNumber),
  );
  if (narrowed.length === 0) {
    throw new DeckEditError(
      `No printing of "${input.card}" matches that set or collector number. ${options(all)}`,
    );
  }
  const inDeck = new Set(ZONE_NAMES.flatMap((zone) => [...zoneCards(body, zone).keys()]));
  const owned = narrowed.filter((printing) => inDeck.has(printing.grpId));
  if (owned.length === 1 && owned[0]) return owned[0].grpId;
  if (narrowed.length === 1 && narrowed[0]) return narrowed[0].grpId;
  throw new DeckEditError(
    `"${input.card}" has ${narrowed.length} printings. Pass set and collector_number, or the grpId. ${options(narrowed)}`,
  );
}

function options(printings: readonly CardPrinting[]): string {
  const shown = printings
    .slice(0, 10)
    .map((p) => `${p.name} (${p.set} ${p.collectorNumber}) grpId ${p.grpId}`);
  const more =
    printings.length > shown.length ? `, and ${printings.length - shown.length} more` : "";
  return `Options: ${shown.join("; ")}${more}.`;
}

function toView(deck: RawDeck, context: DeckContext): DeckView {
  const summary = deck.summary as { DeckId?: unknown; Name?: unknown; Attributes?: unknown };
  const zones = {} as Record<ZoneName, DeckCardView[]>;
  for (const zone of ZONE_NAMES) {
    zones[zone] = [...zoneCards(deck.body, zone)].map(([grpId, quantity]) => ({
      grpId,
      name: context.catalog.nameOf(grpId),
      quantity,
    }));
  }
  return {
    id: String(summary.DeckId ?? ""),
    name: localizeText(typeof summary.Name === "string" ? summary.Name : "", context.translate),
    format: formatOf(summary.Attributes),
    zones,
  };
}

function formatOf(attributes: unknown): DeckSummary["format"] {
  if (!Array.isArray(attributes)) return undefined;
  for (const item of attributes) {
    const { name, value } = (item ?? {}) as { name?: unknown; value?: unknown };
    if (name === "Format" && typeof value === "string") return value;
  }
  return undefined;
}
