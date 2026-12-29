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
export async function findLocalizationDb(
  installDirs: readonly string[],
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
      names
        .filter((name) => LOC_FILE.test(name))
        .map(async (name) => ({
          path: join(raw, name),
          mtime: (await stat(join(raw, name))).mtimeMs,
        })),
    );
    files.sort((a, b) => b.mtime - a.mtime);
    if (files[0]) return files[0].path;
  }
  return undefined;
}

/** Opens the database read-only and looks keys up in one language column. */
export function openTranslator(dbPath: string, language: Language): Translate {
  const db = new Database(dbPath, { readonly: true });
  // `language` is one of LANGUAGES, so it is safe as a column name.
  const query = db.query<{ text: string | null }, [string]>(
    `SELECT "${language}" AS text FROM Loc WHERE Key = ?`,
  );
  return (key) => query.get(key)?.text ?? undefined;
}

type Env = Record<string, string | undefined>;

/**
 * Builds the translator from MTGA_LANGUAGE (default enUS) and MTGA_INSTALL_DIR (default: the
 * usual folders). Without a localization database, keys are left as they are.
 */
export async function loadTranslator(env: Env = Bun.env): Promise<Translate> {
  const language = env["MTGA_LANGUAGE"] ?? "enUS";
  if (!isLanguage(language)) {
    throw new ConfigError(`MTGA_LANGUAGE must be one of: ${LANGUAGES.join(", ")}`);
  }
  const dirs = env["MTGA_INSTALL_DIR"] ? [env["MTGA_INSTALL_DIR"]] : DEFAULT_INSTALL_DIRS;
  const path = await findLocalizationDb(dirs);
  if (!path) return noTranslation;
  try {
    return openTranslator(path, language);
  } catch {
    return noTranslation;
  }
}

function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}
