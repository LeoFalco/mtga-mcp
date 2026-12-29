import { Database } from "bun:sqlite";
import { findRawFile, type Language } from "./localization";

const CARD_FILE = /^Raw_CardDatabase_.*\.mtga$/;

export interface CardPrinting {
  readonly grpId: number;
  readonly name: string;
  readonly set: string;
  readonly collectorNumber: string;
}

/** Card names from the client's card database (SQLite), in one language with English fallback. */
export interface CardCatalog {
  nameOf(grpId: number): string | undefined;
  /** English name, set and collector number of one card, as the game exports it. */
  printing(grpId: number): CardPrinting | undefined;
  /** Card title (shared by every printing) and rarity, from the game's CardRarity. */
  details(grpId: number): CardDetails | undefined;
  /**
   * Titles a format's sets make legal, the way the game's card database works it out: every
   * basic land, plus primary printings in those sets, Alchemy versions only where the format
   * uses them, and only commons (Pauper) or up to uncommons (Artisan) when asked.
   */
  legalTitles(sets: readonly string[], rules: LegalityRules): Set<number> | undefined;
  /** Every non-token printing whose name matches, ignoring case and accents. */
  printings(name: string): CardPrinting[];
}

/** CardRarity in the client: 1 is a basic land, then common, uncommon, rare and mythic. */
export const RARITIES = { 1: "land", 2: "common", 3: "uncommon", 4: "rare", 5: "mythic" } as const;

export interface LegalityRules {
  readonly rebalanced: boolean;
  readonly pauper: boolean;
  readonly artisan: boolean;
}

export interface CardDetails {
  readonly titleId: number;
  readonly rarity: number;
  /** Copies a deck may hold despite the format's limit (AlternateDeckLimit); 0 when none. */
  readonly deckLimit: number;
}

export const emptyCatalog: CardCatalog = {
  nameOf: () => undefined,
  details: () => undefined,
  legalTitles: () => undefined,
  printing: () => undefined,
  printings: () => [],
};

/** Loc rows: 1 is the display name, 0 a plain variant, 2 the name without accents. */
const nameOrder = (alias: string) =>
  `CASE ${alias}.Formatted WHEN 1 THEN 0 WHEN 0 THEN 1 ELSE 2 END`;
const NAME_ORDER = nameOrder("l");

/**
 * The display name can hold rich text tags: an Alchemy card starts with the arena_a sprite,
 * which the game's export writes as "A-", and a few names use italics. This gives the text.
 */
export function plainName(name: string): string {
  let text = "";
  let tag: string | undefined;
  for (const char of name) {
    if (tag === undefined) {
      if (char === "<") tag = "";
      else if (char !== ">") text += char;
    } else if (char === ">") {
      if (tag.startsWith("sprite") && tag.includes('name="arena_a"')) text += "A-";
      tag = undefined;
    } else if (char === "<") {
      tag = "";
    } else {
      tag += char;
    }
  }
  return text.trim();
}

export function openCatalog(db: Database, language: Language): CardCatalog {
  const languages = language === "enUS" ? ["enUS"] : [language, "enUS"];
  // Every language is one of LANGUAGES, so it is safe in a table name.
  const nameQueries = prepareEach(languages, (lang) =>
    db.query<{ name: string }, [number]>(
      `SELECT l.Loc AS name FROM Cards c JOIN Localizations_${lang} l ON l.LocId = c.TitleId
       WHERE c.GrpId = ? AND COALESCE(l.Loc, '') <> '' ORDER BY ${NAME_ORDER} LIMIT 1`,
    ),
  );
  const printingQueries = prepareEach(languages, (lang) =>
    db.query<CardPrinting, [string]>(
      `SELECT c.GrpId AS grpId,
              (SELECT l2.Loc FROM Localizations_${lang} l2
               WHERE l2.LocId = c.TitleId AND COALESCE(l2.Loc, '') <> ''
               ORDER BY ${nameOrder("l2")} LIMIT 1) AS name,
              COALESCE(c.ExpansionCode, '') AS "set",
              COALESCE(c.CollectorNumber, '') AS collectorNumber
       FROM Cards c
       WHERE c.IsToken = 0 AND c.TitleId IN
         (SELECT l.LocId FROM Localizations_${lang} l WHERE l.Loc = ? COLLATE NOCASE)
       ORDER BY c.GrpId DESC`,
    ),
  );
  const printingQuery = prepareEach(["Cards"], () =>
    db.query<{ set: string; collectorNumber: string }, [number]>(
      `SELECT COALESCE(ExpansionCode, '') AS "set", COALESCE(CollectorNumber, '') AS collectorNumber
       FROM Cards WHERE GrpId = ?`,
    ),
  )[0];
  const detailsQuery = prepareEach(["Cards"], () =>
    db.query<CardDetails, [number]>(
      `SELECT TitleId AS titleId, COALESCE(Rarity, 0) AS rarity, COALESCE(AlternateDeckLimit, 0) AS deckLimit
       FROM Cards WHERE GrpId = ? AND TitleId IS NOT NULL`,
    ),
  )[0];
  const nameOf = (grpId: number) => {
    for (const query of nameQueries) {
      const name = query.get(grpId)?.name;
      if (name) return plainName(name);
    }
    return undefined;
  };
  return {
    printing: (grpId) => {
      const row = printingQuery?.get(grpId);
      const english = nameQueries.at(-1)?.get(grpId)?.name;
      const name = english ? plainName(english) : nameOf(grpId);
      return row && name ? { grpId, name, ...row } : undefined;
    },
    nameOf,
    details: (grpId) => detailsQuery?.get(grpId) ?? undefined,
    legalTitles: (sets, rules) => {
      const rarity = rules.pauper ? "AND Rarity <= 2 " : rules.artisan ? "AND Rarity <= 3 " : "";
      const rebalanced = rules.rebalanced
        ? "AND (IsRebalanced = 1 OR RebalancedCardGrpId = 0) "
        : "AND IsRebalanced = 0 ";
      const inSets =
        sets.length > 0 ? `AND ExpansionCode IN (${sets.map(() => "?").join(",")})` : "";
      try {
        const rows = db
          .query<{ titleId: number }, string[]>(
            `SELECT DISTINCT TitleId AS titleId FROM Cards
             WHERE TitleId IS NOT NULL AND (Supertypes = 1 OR (IsPrimaryCard = 1 ${rebalanced}${rarity}${inSets}))`,
          )
          .all(...sets);
        return new Set(rows.map((row) => row.titleId));
      } catch {
        // A card database without these columns cannot say which sets are legal.
        return undefined;
      }
    },
    printings: (name) => {
      for (const query of printingQueries) {
        const rows = query.all(name.trim());
        if (rows.length > 0)
          return rows.map((row) => ({ ...row, name: plainName(row.name ?? "") }));
      }
      return [];
    },
  };
}

/** Prepares one query per language, skipping languages whose table is missing. */
function prepareEach<Q>(languages: readonly string[], prepare: (language: string) => Q): Q[] {
  const queries: Q[] = [];
  for (const language of languages) {
    try {
      queries.push(prepare(language));
    } catch {
      // This client has no table for that language; the English fallback still works.
    }
  }
  return queries;
}

/**
 * Runs `task` with the installation's card database, opened read-only for this call only so
 * game updates can replace it. Without a usable database the catalog knows no cards.
 */
export async function withCatalog<T>(
  installDirs: readonly string[],
  language: Language,
  task: (catalog: CardCatalog) => Promise<T>,
): Promise<T> {
  const path = await findRawFile(installDirs, CARD_FILE);
  let db: Database | undefined;
  let catalog = emptyCatalog;
  if (path) {
    try {
      db = new Database(path, { readonly: true });
      catalog = openCatalog(db, language);
    } catch {
      db?.close();
      db = undefined;
      catalog = emptyCatalog;
    }
  }
  try {
    return await task(catalog);
  } finally {
    db?.close();
  }
}
