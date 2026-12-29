import type { CardCatalog, CardPrinting } from "./cards";
import {
  applyChanges,
  type CardChange,
  type DeckBody,
  DeckEditError,
  ZONE_NAMES,
  type ZoneDiff,
  type ZoneName,
  zoneCards,
} from "./deck-edit";
import { type DeckSummary, getDeck, type RawDeck, type Requester, saveDeck } from "./decks";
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
  const { body, diff } = applyChanges(deck.body, changes);
  const oldName = String(deck.summary["Name"] ?? "");
  const newName = input.name?.trim();
  if (input.name !== undefined && !newName)
    throw new DeckEditError("The deck name cannot be empty");
  const renamed = newName && newName !== oldName ? { from: oldName, to: newName } : undefined;
  if (diff.length === 0 && !renamed)
    throw new DeckEditError("These changes leave the deck as it is");
  const edited: RawDeck = {
    summary: renamed ? { ...deck.summary, Name: renamed.to } : deck.summary,
    body,
  };
  const dryRun = input.dryRun ?? true;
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
