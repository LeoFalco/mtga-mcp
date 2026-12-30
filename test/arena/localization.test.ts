import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findLocalizationDb,
  installDirsFromEnv,
  languageFromEnv,
  localizeDecks,
  localizeFromInstall,
  localizeText,
  translator,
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
  const deck = {
    id: "1",
    name: "?=?Loc/D/N",
    format: "Historic",
    description: "?=?Loc/D/N_Desc",
    premade: true,
  };
  expect(localizeDecks([deck], translate)).toEqual([
    { id: "1", name: "Name", format: "Historic", description: "About", premade: true },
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

describe("localizeFromInstall", () => {
  const deck = {
    id: "1",
    name: "?=?Loc/Decks/A",
    format: "precon",
    description: "",
    premade: true,
  };

  test("translates with the chosen language", async () => {
    const dir = await fakeInstall({ "Raw_ClientLocalization_a.mtga": { "Decks/A": "Deck A" } });
    expect((await localizeFromInstall([deck], "enUS", [dir]))[0]?.name).toBe("Deck A");
    expect((await localizeFromInstall([deck], "ptBR", [dir]))[0]?.name).toBe("pt Deck A");
  });

  test("closes the database so the game can replace it", async () => {
    const dir = await fakeInstall({ "Raw_ClientLocalization_a.mtga": { "Decks/A": "Deck A" } });
    await localizeFromInstall([deck], "enUS", [dir]);
    const path = await findLocalizationDb([dir]);
    if (!path) throw new Error("no database");
    await rm(path);
    expect(await findLocalizationDb([dir])).toBeUndefined();
  });

  test("leaves names alone without a usable database", async () => {
    expect(await localizeFromInstall([deck], "enUS", ["/missing"])).toEqual([deck]);
    const dir = await mkdtemp(join(tmpdir(), "mtga-loc-"));
    const raw = join(dir, "MTGA_Data", "Downloads", "Raw");
    await mkdir(raw, { recursive: true });
    await writeFile(join(raw, "Raw_ClientLocalization_bad.mtga"), "not a database");
    expect(await localizeFromInstall([deck], "enUS", [dir])).toEqual([deck]);
  });
});

describe("languageFromEnv", () => {
  test("defaults to enUS and accepts a known language", () => {
    expect(languageFromEnv({})).toBe("enUS");
    expect(languageFromEnv({ MTGA_LANGUAGE: "ptBR" })).toBe("ptBR");
  });

  test("rejects an unknown language", () => {
    expect(() => languageFromEnv({ MTGA_LANGUAGE: "pt-BR" })).toThrow(ConfigError);
  });
});

test("installDirsFromEnv prefers MTGA_INSTALL_DIR", () => {
  expect(installDirsFromEnv({ MTGA_INSTALL_DIR: "D:\\Games\\MTGA" })).toEqual(["D:\\Games\\MTGA"]);
  expect(installDirsFromEnv({}).length).toBe(3);
});

test("translator treats a failed lookup as an unknown key", () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE Loc(Key TEXT PRIMARY KEY, enUS TEXT)");
  db.run("INSERT INTO Loc VALUES ('K', 'Text')");
  const translate = translator(db, "enUS");
  expect(translate("K")).toBe("Text");
  db.close();
  expect(translate("K")).toBeUndefined();
  expect(translator(new Database(":memory:"), "enUS")("K")).toBeUndefined();
});
