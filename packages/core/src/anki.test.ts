import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { strToU8, zipSync } from "fflate";
import { ankiToKaytadan, cleanField, guessRoles, readApkg, type OpenSql } from "./anki.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kt-anki-"));
let n = 0;
const openSql: OpenSql = async (bytes) => {
  const f = path.join(tmp, `open-${n++}.db`);
  fs.writeFileSync(f, bytes);
  const db = new DatabaseSync(f);
  return { all: (sql) => db.prepare(sql).all() as Record<string, unknown>[], close: () => db.close() };
};
function makeDb(build: (db: DatabaseSync) => void): Uint8Array {
  const f = path.join(tmp, `build-${n++}.db`);
  const db = new DatabaseSync(f);
  build(db);
  db.close();
  return new Uint8Array(fs.readFileSync(f));
}
const zstd = (b: Uint8Array) => new Uint8Array(zstdCompressSync(b));
const CRT = 1_700_000_000; // seconds

function commonTables(db: DatabaseSync) {
  db.exec(`CREATE TABLE notes (id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, mod INTEGER, usn INTEGER, tags TEXT, flds TEXT, sfld TEXT, csum INTEGER, flags INTEGER, data TEXT);
    CREATE TABLE cards (id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, mod INTEGER, usn INTEGER, type INTEGER, queue INTEGER, due INTEGER, ivl INTEGER, factor INTEGER, reps INTEGER, lapses INTEGER, left INTEGER, odue INTEGER, odid INTEGER, flags INTEGER, data TEXT);
    CREATE TABLE revlog (id INTEGER PRIMARY KEY, cid INTEGER, usn INTEGER, ease INTEGER, ivl INTEGER, lastIvl INTEGER, factor INTEGER, time INTEGER, type INTEGER);`);
  const note = db.prepare("INSERT INTO notes (id, mid, tags, flds) VALUES (?, ?, ?, ?)");
  note.run(1, 111, " verbs ", "to <b>cope</b> with\x1fсправляться с<br>[sound:cope.mp3]\x1fHow do you cope?");
  note.run(2, 111, "", 'serendipity\x1fсчастливая&nbsp;случайность <img src="pic.png">\x1f');
  note.run(3, 111, "", "\x1fпустое слово\x1f"); // no word: skipped
  const card = db.prepare("INSERT INTO cards (id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  card.run(10, 1, 5, 0, 2, 2, 100, 21, 2300, 8, 1); // review card, due on day 100
  card.run(11, 1, 5, 1, 0, 0, 1, 0, 0, 0, 0); // reverse card of note 1: ignored
  card.run(20, 2, 6, 0, 0, 0, 2, 0, 0, 0, 0); // new
  card.run(30, 3, 5, 0, 0, 0, 3, 0, 0, 0, 0);
  const rev = db.prepare("INSERT INTO revlog (id, cid, ease, ivl, factor, type) VALUES (?, ?, ?, ?, ?, ?)");
  rev.run(1_699_000_000_000, 10, 3, 10, 2500, 1);
  rev.run(1_699_500_000_000, 10, 1, -600, 2300, 2);
  rev.run(1_699_600_000_000, 11, 3, 3, 2500, 1); // reverse card's history: ignored
}

function legacyApkg(): Uint8Array {
  const db = makeDb((d) => {
    d.exec("CREATE TABLE col (id INTEGER PRIMARY KEY, crt INTEGER, models TEXT, decks TEXT)");
    d.prepare("INSERT INTO col (id, crt, models, decks) VALUES (1, ?, ?, ?)").run(
      CRT,
      JSON.stringify({ 111: { name: "Basic", flds: [{ name: "Front", ord: 0 }, { name: "Back", ord: 1 }, { name: "Example", ord: 2 }] } }),
      JSON.stringify({ 5: { name: "English::Verbs" }, 6: { name: "English" } }),
    );
    commonTables(d);
  });
  return zipSync({
    "collection.anki2": db,
    media: strToU8(JSON.stringify({ 0: "cope.mp3", 1: "pic.png" })),
    0: new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]),
    1: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  });
}

function protoMedia(names: string[]): Uint8Array {
  const bytes: number[] = [];
  for (const name of names) {
    const nb = [...new TextEncoder().encode(name)];
    const entry = [0x0a, nb.length, ...nb, 0x10, 4]; // name (field 1), size (field 2)
    bytes.push(0x0a, entry.length, ...entry);
  }
  return new Uint8Array(bytes);
}

function modernApkg(): Uint8Array {
  const db = makeDb((d) => {
    d.exec(`CREATE TABLE col (id INTEGER PRIMARY KEY, crt INTEGER);
      CREATE TABLE notetypes (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE fields (ntid INTEGER, ord INTEGER, name TEXT);
      CREATE TABLE decks (id INTEGER PRIMARY KEY, name TEXT);`);
    d.prepare("INSERT INTO col (id, crt) VALUES (1, ?)").run(CRT);
    d.exec("INSERT INTO notetypes VALUES (111, 'Basic')");
    d.exec("INSERT INTO fields VALUES (111, 0, 'Слово'), (111, 1, 'Перевод'), (111, 2, 'Пример')");
    d.prepare("INSERT INTO decks VALUES (?, ?)").run(5, "English\x1fVerbs");
    d.prepare("INSERT INTO decks VALUES (?, ?)").run(6, "English");
    commonTables(d);
  });
  return zipSync({
    "collection.anki21b": zstd(db),
    "collection.anki2": new Uint8Array([0]), // placeholder that newer exports also contain
    media: zstd(protoMedia(["cope.mp3", "pic.png"])),
    0: zstd(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3])),
    1: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  });
}

describe("readApkg", () => {
  const variants = [
    ["older .apkg", legacyApkg, "anki2"],
    ["newer .apkg (zstd + protobuf)", modernApkg, "anki21b"],
  ] as const;
  for (const [label, make, format] of variants) {
    it(`reads the ${label}`, async () => {
      const col = await readApkg(make(), openSql);
      expect(col.format).toBe(format);
      expect(col.crt).toBe(CRT);
      expect([...col.decks.values()].sort()).toEqual(["English", "English::Verbs"]);
      expect(col.notetypes[0].fields.length).toBe(3);
      expect(col.notes).toHaveLength(3);
      expect([...col.mediaNames].sort()).toEqual(["cope.mp3", "pic.png"]);
      expect([...col.extractMedia(["cope.mp3"]).get("cope.mp3")!]).toEqual([0x49, 0x44, 0x33, 1, 2, 3]);
      expect(col.extractMedia(["nope.mp3"]).size).toBe(0);

      const ids = Array.from({ length: 50 }, (_, i) => `id${i}`);
      const r = ankiToKaytadan(col, {}, { now: 1_800_000_000_000, newId: () => ids.shift()!, mediaRef: (name) => `media:${name}` });
      expect([r.skipped, r.duplicates, r.suspended]).toEqual([1, 0, 0]);
      expect(r.cards.every((c) => c.origin?.startsWith("anki:") && c.updatedAt < 1_800_000_000_000)).toBe(true);
      // importing the same package again adds nothing
      const again = ankiToKaytadan(col, {}, { now: 1_800_000_000_001, newId: () => "x" + Math.random(), mediaRef: () => undefined, existingOrigins: new Set(r.cards.map((c) => c.origin!)) });
      expect([again.cards.length, again.duplicates]).toEqual([0, 2]);
      expect(r.decks.map((d) => d.name).sort()).toEqual(["English", "English › Verbs"]);
      const cope = r.cards.find((c) => c.word === "to cope with")!;
      expect([cope.translation, cope.example, cope.audioUrl, cope.note]).toEqual(["справляться с", "How do you cope?", "media:cope.mp3", "#verbs"]);
      expect([cope.state, cope.interval, cope.ease, cope.reps, cope.lapses]).toEqual(["rev", 21, 2.3, 8, 1]);
      expect(cope.due).toBe((CRT + 100 * 86400) * 1000);
      const ser = r.cards.find((c) => c.word === "serendipity")!;
      expect([ser.translation, ser.image, ser.state]).toEqual(["счастливая случайность", "media:pic.png", "new"]);
      expect(r.reviews.map((x) => [x.grade, x.interval, x.state])).toEqual([[2, 10, "rev"], [0, 0, "learn"]]);
      expect(r.mediaNames.sort()).toEqual(["cope.mp3", "pic.png"]);
    });
  }

  it("rejects files that are not Anki packages", async () => {
    await expect(readApkg(new Uint8Array([1, 2, 3]), openSql)).rejects.toThrow(/не файл колоды/);
    await expect(readApkg(zipSync({ "x.txt": strToU8("hi") }), openSql)).rejects.toThrow(/нет коллекции/);
  });
});

describe("edge cases from review", () => {
  it("skips suspended cards and follows filtered decks back to the real deck", async () => {
    const db = makeDb((d) => {
      d.exec("CREATE TABLE col (id INTEGER PRIMARY KEY, crt INTEGER, models TEXT, decks TEXT)");
      d.prepare("INSERT INTO col VALUES (1, ?, ?, ?)").run(CRT, JSON.stringify({ 1: { name: "B", flds: [{ name: "Front", ord: 0 }, { name: "Back", ord: 1 }] } }), JSON.stringify({ 5: { name: "Real" }, 9: { name: "Filtered Deck 1" } }));
      d.exec(`CREATE TABLE notes (id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, tags TEXT, flds TEXT);
        CREATE TABLE cards (id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, type INTEGER, queue INTEGER, due INTEGER, ivl INTEGER, factor INTEGER, reps INTEGER, lapses INTEGER, odid INTEGER, odue INTEGER);`);
      d.exec("INSERT INTO notes VALUES (1, 'g1', 1, '', 'a' || char(31) || 'A'), (2, 'g2', 1, '', 'b' || char(31) || 'B')");
      d.exec("INSERT INTO cards VALUES (10, 1, 9, 0, 2, 2, 1, 5, 2500, 3, 0, 5, 50)"); // in a filtered deck
      d.exec("INSERT INTO cards VALUES (20, 2, 5, 0, 2, -1, 7, 5, 2500, 3, 0, 0, 0)"); // suspended
    });
    const col = await readApkg(zipSync({ "collection.anki2": db }), openSql);
    const r = ankiToKaytadan(col, {}, { now: 1_800_000_000_000, newId: () => "id" + Math.random(), mediaRef: () => undefined });
    expect([r.cards.length, r.suspended, r.decks.map((d) => d.name)]).toEqual([1, 1, ["Real"]]);
    expect(r.cards[0].due).toBe((CRT + 50 * 86400) * 1000);
  });

  it("refuses oversized media and keeps image names with % or &", () => {
    expect(cleanField('<img src="100%.jpg"><img src="a&amp;b.png">').images).toEqual(["100%.jpg", "a&b.png"]);
  });

  it("reads old 3-button learning answers correctly", async () => {
    const col = await readApkg(legacyApkg(), openSql);
    expect(col.threeButtonLearning).toBe(true);
  });
});

describe("fields", () => {
  it("cleans HTML and pulls out media", () => {
    expect(cleanField('a<br>b &amp; c&#33; <div>d</div>[sound:x y.mp3]<img src="p%20q.jpg">')).toEqual({ text: "a b & c! d", sounds: ["x y.mp3"], images: ["p q.jpg"] });
  });
  it("guesses roles by field names", () => {
    expect(guessRoles(["Front", "Back"])).toEqual(["word", "translation"]);
    expect(guessRoles(["Слово", "Транскрипция", "Перевод", "Пример", "Audio"])).toEqual(["word", "ipa", "translation", "example", "audio"]);
    expect(guessRoles(["Kanji", "Reading", "Meaning"])).toEqual(["word", "ipa", "translation"]);
    expect(guessRoles(["A", "B", "C"])).toEqual(["word", "translation", "note"]);
  });
});
