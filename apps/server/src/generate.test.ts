import { describe, expect, it } from "vitest";
import { clean, cleanOptions, DAILY_GENERATIONS_PER_USER, makeGenerator, pickJson } from "./generate.ts";

const DOC = "Алгоритм — это конечная последовательность шагов. Переменная хранит значение. ".repeat(3);
const reply = (content: unknown, status = 200) =>
  (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status })) as unknown as typeof fetch;
const gen = (f: typeof fetch, key: string | null = "k") => makeGenerator({ fetch: f, url: "https://ai.test/v1", key, model: "m" });

describe("clean", () => {
  it("keeps valid cards, drops empty and repeated ones", () => {
    const out = clean("cards", { cards: [{ word: "Алгоритм", translation: "шаги" }, { word: "алгоритм", translation: "x" }, { word: "", translation: "y" }, { word: "Переменная", translation: "хранит значение", example: "x = 1" }] }, 10);
    expect(out).toEqual({ kind: "cards", cards: [{ word: "Алгоритм", translation: "шаги" }, { word: "Переменная", translation: "хранит значение", example: "x = 1" }] });
  });

  it("drops questions with a wrong answer index or repeated options", () => {
    const ok = { q: "Что такое алгоритм?", options: ["шаги", "число", "файл", "экран"], answer: 0 };
    const out = clean("quiz", { questions: [ok, { ...ok, answer: 4 }, { ...ok, options: ["a", "a", "b", "c"] }, { ...ok, answer: "1" }] }, 10);
    expect(out.kind === "quiz" && out.questions).toEqual([ok, { ...ok, answer: 1 }]);
  });
});

describe("generate", () => {
  it("sends the document to the AI and returns cleaned cards", async () => {
    let body: { model?: string; messages?: { content: string }[] } = {};
    const f = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cards":[{"word":"Алгоритм","translation":"шаги"}]}' } }] }));
    }) as unknown as typeof fetch;
    const out = await gen(f).generate("u1", "cards", DOC, 5, "ru", 0);
    expect(out).toEqual({ kind: "cards", cards: [{ word: "Алгоритм", translation: "шаги" }] });
    expect(body.model).toBe("m");
    expect(body.messages?.[0].content).toContain("<doc>");
  });

  it("explains a missing key, a busy service and an empty answer", async () => {
    await expect(gen(reply({}), null).generate("u1", "quiz", DOC, 5, "ru", 0)).rejects.toMatchObject({ status: 503 });
    await expect(gen(reply({}, 429)).generate("u1", "quiz", DOC, 5, "ru", 0)).rejects.toMatchObject({ status: 429 });
    await expect(gen(reply({ questions: [] })).generate("u1", "quiz", DOC, 5, "ru", 0)).rejects.toMatchObject({ status: 502 });
  });

  it("limits generations per account per day", async () => {
    const g = gen(reply({ cards: [{ word: "a", translation: "b" }] }));
    for (let i = 0; i < DAILY_GENERATIONS_PER_USER; i++) await g.generate("u1", "cards", DOC, 3, "ru", 0);
    await expect(g.generate("u1", "cards", DOC, 3, "ru", 0)).rejects.toMatchObject({ status: 429 });
    await expect(g.generate("u2", "cards", DOC, 3, "ru", 0)).resolves.toBeTruthy();
    await expect(g.generate("u1", "cards", DOC, 3, "ru", 86_400_000)).resolves.toBeTruthy();
  });

  it.each([404, 429])("switches to the backup model when the main one answers %i", async (status) => {
    const models: string[] = [];
    const f = (async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model;
      models.push(model);
      if (model === "m") return new Response("{}", { status });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cards":[{"word":"a","translation":"b"}]}' } }] }));
    }) as unknown as typeof fetch;
    const g = makeGenerator({ fetch: f, url: "https://ai.test/v1", key: "k", model: "m", backupModel: "free" });
    await expect(g.generate("u1", "cards", DOC, 3, "ru", 0)).resolves.toMatchObject({ kind: "cards" });
    expect(models).toEqual(["m", "free"]);
  });
});

describe("pickJson", () => {
  it("finds JSON inside prose and code fences", () => {
    expect(pickJson('Вот ответ: ```json {"cards":[]} ```')).toEqual({ cards: [] });
    expect(() => pickJson("нет json")).toThrow();
  });
});

describe("options", () => {
  const items = [{ q: "Основание Казахского ханства", a: "1465" }, { q: "Столица", a: "Астана" }];

  it("keeps three distinct wrong answers that differ from the correct one", () => {
    const out = cleanOptions({ items: [{ wrong: ["1456", "1465", "1500", "1500", "1731"] }, { wrong: ["Алматы"] }] }, items);
    expect(out).toEqual([["1456", "1500", "1731"], []]);
  });

  it("asks the AI with the student's items and focus-specific prompts", async () => {
    const sent: string[] = [];
    const f = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).messages[0].content);
      const content = sent.length === 1 ? '{"items":[{"wrong":["1456","1500","1731"]},{"wrong":["Алматы","Шымкент","Караганда"]}]}' : '{"cards":[{"word":"Основание ханства","translation":"1465"}]}';
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    }) as unknown as typeof fetch;
    const g = gen(f);
    expect(await g.options("u1", items, "ru", 0)).toEqual({ options: [["1456", "1500", "1731"], ["Алматы", "Шымкент", "Караганда"]] });
    expect(sent[0]).toContain("Основание Казахского ханства");
    await g.generate("u1", "cards", DOC, 5, "ru", 0, "dates");
    expect(sent[1]).toContain("important dates");
  });
});
