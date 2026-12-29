import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCatalog, plainName, withCatalog } from "../../src/arena/cards";

function fakeCardDb(db: Database): Database {
  db.run(
    "CREATE TABLE Cards(GrpId INT PRIMARY KEY, TitleId INT, ExpansionCode TEXT, CollectorNumber TEXT, IsToken INT)",
  );
  for (const lang of ["enUS", "ptBR"]) {
    db.run(
      `CREATE TABLE Localizations_${lang}(LocId INT, Formatted INT, Loc TEXT, PRIMARY KEY (LocId, Formatted))`,
    );
  }
  const card = db.prepare("INSERT INTO Cards VALUES (?, ?, ?, ?, ?)");
  card.run(10, 100, "M19", "152", 0);
  card.run(11, 100, "DMU", "137", 0);
  card.run(12, 101, "NEO", "141", 0);
  card.run(13, 100, "TKN", "1", 1);
  card.run(14, 102, "ZNR", "105", 0);
  card.run(15, 103, "SPG", "1", 0);
  const en = db.prepare("INSERT INTO Localizations_enUS VALUES (?, ?, ?)");
  en.run(100, 1, "Lightning Strike");
  en.run(101, 1, "Éclair");
  en.run(101, 2, "Eclair");
  en.run(102, 1, '<sprite="SpriteSheet_MiscIcons" name="arena_a">Hagra Constrictor');
  en.run(102, 0, "A-Hagra Constrictor");
  en.run(103, 0, "");
  en.run(103, 1, "<i>Galaxy</i>-Class Côte");
  en.run(103, 2, "Galaxy-Class Cote");
  db.prepare("INSERT INTO Localizations_ptBR VALUES (?, ?, ?)").run(100, 1, "Golpe Relampejante");
  return db;
}

test("names cards in the chosen language, with English as fallback", () => {
  const db = fakeCardDb(new Database(":memory:"));
  const pt = openCatalog(db, "ptBR");
  expect(pt.nameOf(10)).toBe("Golpe Relampejante");
  expect(pt.nameOf(12)).toBe("Éclair");
  expect(pt.nameOf(999)).toBeUndefined();
});

test("falls back to English when the chosen language has no table", () => {
  const db = fakeCardDb(new Database(":memory:"));
  const catalog = openCatalog(db, "koKR");
  expect(catalog.nameOf(10)).toBe("Lightning Strike");
  expect(catalog.printings("Lightning Strike")).toHaveLength(2);
});

test("finds every non-token printing by name, ignoring case and accents", () => {
  const catalog = openCatalog(fakeCardDb(new Database(":memory:")), "enUS");
  expect(catalog.printings("lightning strike").map((p) => p.grpId)).toEqual([11, 10]);
  expect(catalog.printings("Eclair")).toEqual([
    { grpId: 12, name: "Éclair", set: "NEO", collectorNumber: "141" },
  ]);
  expect(catalog.printings("Nope")).toEqual([]);
});

test("withCatalog reads the installation's card database and knows nothing without one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mtga-cards-"));
  const raw = join(dir, "MTGA_Data", "Downloads", "Raw");
  await mkdir(raw, { recursive: true });
  const db = fakeCardDb(new Database(join(raw, "Raw_CardDatabase_abc.mtga"), { create: true }));
  db.close();
  expect(await withCatalog([dir], "enUS", async (c) => c.nameOf(10))).toBe("Lightning Strike");
  expect(await withCatalog(["/missing"], "enUS", async (c) => c.nameOf(10))).toBeUndefined();
});

test("names come without rich text tags, keeping accents, as the game's export writes them", () => {
  const catalog = openCatalog(fakeCardDb(new Database(":memory:")), "enUS");
  expect(catalog.nameOf(14)).toBe("A-Hagra Constrictor");
  expect(catalog.nameOf(15)).toBe("Galaxy-Class Côte");
  expect(catalog.printing(15)?.name).toBe("Galaxy-Class Côte");
  expect(catalog.printings("A-Hagra Constrictor")).toEqual([
    { grpId: 14, name: "A-Hagra Constrictor", set: "ZNR", collectorNumber: "105" },
  ]);
  expect(catalog.printings("Galaxy-Class Cote")[0]?.name).toBe("Galaxy-Class Côte");
});

test("plainName turns the Alchemy sprite into A- and drops other tags", () => {
  expect(plainName('<sprite="SpriteSheet_MiscIcons" name="arena_a">Hagra Constrictor')).toBe(
    "A-Hagra Constrictor",
  );
  expect(plainName("<nobr>Type-2</nobr> Phaser")).toBe("Type-2 Phaser");
  expect(plainName("Shock")).toBe("Shock");
  expect(plainName("<<i>i>Odd")).toBe("iOdd");
  expect(plainName("Broken <i")).toBe("Broken");
});
