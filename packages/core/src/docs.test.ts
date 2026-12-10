import { describe, expect, it } from "vitest";
import { isValidRecord, locate, mergeRecord, paragraphs, parseSource, PART_CHARS, sourceRef, splitDoc, type DocPart } from "./index.ts";

describe("paragraphs", () => {
  it("joins lines broken by a PDF page and keeps headings apart", () => {
    const pdf = [
      "Строение клетки",
      "Клетка является основной структурной единицей всех живых",
      "организмов. Она окружена мембраной, которая отделяет внут-",
      "реннее содержимое от внешней среды и регулирует обмен",
      "веществ.",
      "Ядро",
      "Ядро хранит наследственную информацию в виде молекул ДНК.",
    ].join("\n");
    expect(paragraphs(pdf)).toEqual([
      "Строение клетки",
      "Клетка является основной структурной единицей всех живых организмов. Она окружена мембраной, которая отделяет внутреннее содержимое от внешней среды и регулирует обмен веществ.",
      "Ядро",
      "Ядро хранит наследственную информацию в виде молекул ДНК.",
    ]);
  });
  it("keeps Word paragraphs, empty lines always separate", () => {
    expect(paragraphs("Первый абзац про клетку\n\nвторой абзац.\n\n\nТретий.")).toEqual(["Первый абзац про клетку", "второй абзац.", "Третий."]);
  });
  it("cuts a wall of text after sentences and loses nothing", () => {
    const wall = Array.from({ length: 60 }, (_, i) => `Это предложение номер ${i} о клетке.`).join(" ");
    const ps = paragraphs(wall);
    expect(ps.length).toBeGreaterThan(2);
    expect(ps.every((p) => p.length <= 900 && p.endsWith("."))).toBe(true);
    expect(ps.join(" ")).toBe(wall);
    expect(paragraphs("а".repeat(5000)).join("")).toBe("а".repeat(5000));
  });
});

describe("parts", () => {
  it("parts fit the AI's limit and together are the whole text", () => {
    const text = Array.from({ length: 200 }, (_, i) => `Абзац ${i}. ${"слово ".repeat(30).trim()}.`).join("\n");
    const parts = splitDoc(text);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((p) => p.length <= PART_CHARS)).toBe(true);
    expect(parts.join("\n")).toBe(paragraphs(text).join("\n"));
    expect(splitDoc(text)).toEqual(parts);
    // cutting a stored part again changes nothing: card links stay valid
    expect(parts[1].split("\n").length).toBeGreaterThan(10);
  });
  it("an empty text has no parts", () => expect(splitDoc(" \n ")).toEqual([]));
});

describe("where a card comes from", () => {
  const pars = [
    "Мембрана клетки",
    "Мембрана отделяет содержимое клетки от внешней среды и состоит из липидов и белков.",
    "Ядро хранит ДНК. Его открыл Роберт Броун в 1831 году.",
    "Митохондрии вырабатывают энергию для всей клетки.",
  ];
  it("by the quote, even with small differences", () => {
    expect(locate(pars, { quote: "состоит из липидов и белков", word: "Состав" })).toBe(1);
    expect(locate(pars, { quote: "митохондрия вырабатывает энергию клетки", word: "Органоид" })).toBe(3);
  });
  it("without a quote: the term in another form, not the heading", () => {
    expect(locate(pars, { word: "Мембрана", translation: "оболочка клетки" })).toBe(1);
    expect(locate(pars, { word: "Митохондрия", translation: "органоид" })).toBe(3);
  });
  it("dates", () => expect(locate(pars, { word: "Открытие ядра Робертом Броуном", translation: "1831" })).toBe(2));
  it("nothing similar: no link", () => expect(locate(pars, { word: "Фотосинтез", translation: "питание растений светом" })).toBe(-1));
  it("the link survives as text", () => {
    const ref = { doc: "1b4e28ba-2fa1-11d2-883f-0016d3cca427", part: 3, par: 12 };
    expect(parseSource(sourceRef(ref))).toEqual(ref);
    for (const bad of [undefined, "", "a:b:c", "x:1", "x:1:2:3"]) expect(parseSource(bad)).toBeUndefined();
  });
});

describe("sync of materials", () => {
  const part = (patch: Partial<DocPart> = {}): DocPart => ({ id: "d1:0", docId: "d1", i: 0, text: "т".repeat(PART_CHARS), updatedAt: 1, ...patch });
  const summary = { about: "О клетке", sections: [{ title: "Ядро", points: ["Хранит ДНК"] }] };
  it("a full part with a summary fits, a broken one is refused", () => {
    expect(isValidRecord("part", "d1:0", part({ summary }))).toBe(true);
    expect(isValidRecord("part", "d1:0", part({ text: "т".repeat(70_000) }))).toBe(false);
    expect(isValidRecord("part", "d1:0", part({ summary: { about: 1 } as never }))).toBe(false);
    expect(isValidRecord("doc", "d1", { id: "d1", deckId: "k", name: "Лекция", chars: 10, parts: 1, createdAt: 1, updatedAt: 1 })).toBe(true);
    expect(isValidRecord("doc", "d1", { id: "d1", name: "Лекция", updatedAt: 1 })).toBe(false);
  });
  it("the newer version wins whatever the order", () => {
    const a = part(), b = part({ summary, updatedAt: 2 });
    expect(mergeRecord("part", a, b)).toEqual(b);
    expect(mergeRecord("part", b, a)).toEqual(b);
  });
});
