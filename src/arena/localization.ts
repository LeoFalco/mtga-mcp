import { Database } from "bun:sqlite";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError } from "../config";
import type { DeckSummary } from "./decks";

/** Columns of the client's `Loc` table, one per language the game ships. */
export const LANGUAGES = ["enUS", "ptBR", "frFR", "itIT", "deDE", "esES", "jaJP", "koKR"] as const;
export type Language = (typeof LANGUAGES)[number];

/** Usual MTG Arena installation folders on Windows. */
export const DEFAULT_INSTALL_DIRS = [
  "C:\\Program Files\\Wizards of the Coast\\MTGA",
  "C:\\Program Files\\Epic Games\\MagicTheGathering",
  "C:\\Program Files (x86)\\Steam\\steamapps\\common\\MTGA",
];

/** Text the server sends as a localization key instead of a display string. */
const LOC_PREFIX = "?=?Loc/";
const LOC_FILE = /^Raw_ClientLocalization_.*\.mtga$/;

/** Returns the display string for a localization key, or undefined when it is unknown. */
export type Translate = (key: string) => string | undefined;

export const noTranslation: Translate = () => undefined;

/** Replaces a `?=?Loc/<key>` text with its translation; any other text is returned as is. */
export function localizeText(text: string, translate: Translate): string {
  if (!text.startsWith(LOC_PREFIX)) return text;
  return translate(text.slice(LOC_PREFIX.length)) ?? text;
}

export function localizeDecks(decks: readonly DeckSummary[], translate: Translate): DeckSummary[] {
  return decks.map((deck) => ({
    ...deck,
    name: localizeText(deck.name, translate),
    description: localizeText(deck.description, translate),
  }));
}

/**
 * Finds the client's localization database (SQLite) in the first installation folder that
 * has one. The file name carries a content hash that changes on updates, so the newest wins.
 */
export function findLocalizationDb(installDirs: readonly string[]): Promise<string | undefined> {
  return findRawFile(installDirs, LOC_FILE);
}

/**
 * Finds the newest file matching `pattern` in MTGA_Data/Downloads/Raw of the first installation
 * folder that has one. Raw file names carry a content hash that changes on client updates.
 */
export async function findRawFile(
  installDirs: readonly string[],
  pattern: RegExp,
): Promise<string | undefined> {
  for (const dir of installDirs) {
    const raw = join(dir, "MTGA_Data", "Downloads", "Raw");
    let names: string[];
    try {
      names = await readdir(raw);
    } catch {
      continue;
    }
    const files = await Promise.all(
      names.filter((name) => pattern.test(name)).map((name) => withMtime(join(raw, name))),
    );
    const newest = files.filter((file) => file !== undefined).sort((a, b) => b.mtime - a.mtime)[0];
    if (newest) return newest.path;
  }
  return undefined;
}

/** A file removed or locked between readdir and stat (during an update) is skipped. */
async function withMtime(path: string): Promise<{ path: string; mtime: number } | undefined> {
  try {
    return { path, mtime: (await stat(path)).mtimeMs };
  } catch {
    return undefined;
  }
}

type Env = Record<string, string | undefined>;

/** MTGA_LANGUAGE, default enUS. Checked before any network call so a typo fails fast. */
export function languageFromEnv(env: Env = Bun.env): Language {
  const language = env["MTGA_LANGUAGE"] ?? "enUS";
  if (!isLanguage(language)) {
    throw new ConfigError(`MTGA_LANGUAGE must be one of: ${LANGUAGES.join(", ")}`);
  }
  return language;
}

/** MTGA_INSTALL_DIR, or the usual installation folders. */
export function installDirsFromEnv(env: Env = Bun.env): readonly string[] {
  return env["MTGA_INSTALL_DIR"] ? [env["MTGA_INSTALL_DIR"]] : DEFAULT_INSTALL_DIRS;
}

/**
 * Runs `task` with a translator over the newest localization database of the installation.
 * The file is opened read-only for this call only, so game updates can replace it. Without a
 * usable database, keys are left as they are.
 */
export async function withTranslator<T>(
  installDirs: readonly string[],
  language: Language,
  task: (translate: Translate) => Promise<T>,
): Promise<T> {
  const path = await findLocalizationDb(installDirs);
  let db: Database | undefined;
  if (path) {
    try {
      db = new Database(path, { readonly: true });
    } catch {
      db = undefined;
    }
  }
  try {
    return await task(db ? translator(db, language) : noTranslation);
  } finally {
    db?.close();
  }
}

/** Translates deck names and descriptions; see withTranslator. */
export function localizeFromInstall(
  decks: readonly DeckSummary[],
  language: Language,
  installDirs: readonly string[],
): Promise<DeckSummary[]> {
  return withTranslator(installDirs, language, async (translate) =>
    localizeDecks(decks, translate),
  );
}

/** Looks keys up in one language column; a failed lookup counts as an unknown key. */
export function translator(db: Database, language: Language): Translate {
  let query: ReturnType<typeof db.query<{ text: string | null }, [string]>>;
  try {
    // `language` is one of LANGUAGES, so it is safe as a column name.
    query = db.query<{ text: string | null }, [string]>(
      `SELECT "${language}" AS text FROM Loc WHERE Key = ?`,
    );
  } catch {
    return noTranslation;
  }
  return (key) => {
    try {
      return query.get(key)?.text ?? undefined;
    } catch {
      return undefined;
    }
  };
}

function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}
