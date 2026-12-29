import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findLocalizationDb,
  loadTranslator,
  localizeDecks,
  localizeText,
  noTranslation,
  openTranslator,
} from "../../src/arena/localization";
import { ConfigError } from "../../src/config";

async function fakeInstall(files: Record<string, Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mtga-loc-"));
  const raw = join(dir, "MTGA_Data", "Downloads", "Raw");
  await mkdir(raw, { recursive: true });
  let age = 0;
  for (const [name, rows] of Object.entries(files)) {
    const path = join(raw, name);
    const db = new Database(path, { create: true });
    db.run("CREATE TABLE Loc(Key TEXT PRIMARY KEY, Bundle TEXT, enUS TEXT, ptBR TEXT)");
    for (const [key, text] of Object.entries(rows)) {
      db.run("INSERT INTO Loc(Key, enUS, ptBR) VALUES (?, ?, ?)", [key, text, `pt ${text}`]);
    }
    db.close();
    // Later entries are newer.
    const when = new Date(Date.UTC(2026, 0, 1 + age++));
    await utimes(path, when, when);
  }
  return dir;
}

describe("localizeText", () => {
  const translate = (key: string) => (key === "Decks/A" ? "Deck A" : undefined);

  test("translates localization keys", () => {
    expect(localizeText("?=?Loc/Decks/A", translate)).toBe("Deck A");
  });

  test("keeps player names and unknown keys", () => {
    expect(localizeText("Mono Red", translate)).toBe("Mono Red");
    expect(localizeText("?=?Loc/Decks/B", translate)).toBe("?=?Loc/Decks/B");
  });
});

test("localizeDecks translates names and descriptions", () => {
  const translate = (key: string) => ({ "D/N": "Name", "D/N_Desc": "About" })[key];
  const deck = { id: "1", name: "?=?Loc/D/N", format: "Historic", description: "?=?Loc/D/N_Desc" };
  expect(localizeDecks([deck], translate)).toEqual([
    { id: "1", name: "Name", format: "Historic", description: "About" },
  ]);
});

describe("findLocalizationDb", () => {
  test("picks the newest localization file", async () => {
    const dir = await fakeInstall({
      "Raw_ClientLocalization_old.mtga": {},
      "Raw_ClientLocalization_new.mtga": {},
    });
    expect(await findLocalizationDb(["/missing", dir])).toEndWith(
      "Raw_ClientLocalization_new.mtga",
    );
  });

  test("returns undefined without an installation", async () => {
    expect(await findLocalizationDb(["/missing"])).toBeUndefined();
  });
});

describe("loadTranslator", () => {
  test("reads the language chosen in MTGA_LANGUAGE", async () => {
    const dir = await fakeInstall({ "Raw_ClientLocalization_a.mtga": { "Decks/A": "Deck A" } });
    const en = await loadTranslator({ MTGA_INSTALL_DIR: dir });
    const pt = await loadTranslator({ MTGA_INSTALL_DIR: dir, MTGA_LANGUAGE: "ptBR" });
    expect(en("Decks/A")).toBe("Deck A");
    expect(pt("Decks/A")).toBe("pt Deck A");
    expect(en("Decks/Missing")).toBeUndefined();
  });

  test("leaves keys alone without a localization database", async () => {
    expect(await loadTranslator({ MTGA_INSTALL_DIR: "/missing" })).toBe(noTranslation);
  });

  test("rejects an unknown language", async () => {
    await expect(loadTranslator({ MTGA_LANGUAGE: "xxXX" })).rejects.toBeInstanceOf(ConfigError);
  });
});

test("openTranslator reads one language column", async () => {
  const dir = await fakeInstall({ "Raw_ClientLocalization_a.mtga": { K: "Text" } });
  const path = await findLocalizationDb([dir]);
  if (!path) throw new Error("no database");
  expect(openTranslator(path, "ptBR")("K")).toBe("pt Text");
});
