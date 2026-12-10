import { describe, expect, it } from "vitest";
import { clean, cleanCheck, cleanUsage, cleanOptions, DAILY_CHECKS_PER_USER, DAILY_GENERATIONS_PER_USER, makeGenerator, pickJson } from "./generate.ts";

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

  it("keeps the words copied from the document", () => {
    expect(clean("cards", { cards: [{ word: "a", translation: "b", quote: " конечная  последовательность " }] }, 5)).toEqual({ kind: "cards", cards: [{ word: "a", translation: "b", quote: "конечная последовательность" }] });
  });

  it("summary: empty sections and odd values are dropped", () => {
    const out = clean("summary", { about: "О шагах", sections: [{ title: "Шаги", points: ["Конечны", "", 5] }, { title: "Пусто", points: [] }, null, { points: ["Без названия"] }] }, 10);
    expect(out).toEqual({ kind: "summary", summary: { about: "О шагах", sections: [{ title: "Шаги", points: ["Конечны"] }, { title: "", points: ["Без названия"] }] } });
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

  it("tells the AI what the student already has; a summary without points is an error", async () => {
    let sent = "";
    const f = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body)).messages[0].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cards":[{"word":"a","translation":"b"}]}' } }] }));
    }) as unknown as typeof fetch;
    await gen(f).generate("u1", "cards", DOC, 3, "ru", 0, "terms", ["Алгоритм"]);
    expect(sent).toContain('<known>\n["Алгоритм"]');
    await gen(f).generate("u1", "cards", DOC, 3, "ru", 0);
    expect(sent).not.toContain("<known>");
    await expect(gen(reply({ about: "x", sections: [] })).generate("u1", "summary", DOC, 3, "ru", 0)).rejects.toMatchObject({ status: 502 });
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

describe("meaning check", () => {
  const item = { q: "huge", expected: "огромный", given: "очень большой" };

  it("asks the AI once per card and answer, then remembers the verdict", async () => {
    let calls = 0, prompt = "";
    const f = (async (_url: string, init: RequestInit) => {
      calls++;
      prompt = JSON.parse(String(init.body)).messages[0].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n{"ok":true,"why":"Синоним"}\n```' } }] }));
    }) as unknown as typeof fetch;
    const g = gen(f);
    expect(await g.check("u1", item, 0)).toEqual({ ok: true, why: "Синоним" });
    expect(await g.check("u2", { ...item, given: "Очень  большой!" }, 0)).toEqual({ ok: true, why: "Синоним" });
    expect(calls).toBe(1);
    expect(prompt).toContain("<card>");
    expect(prompt).toContain("очень большой");
    // an empty answer is wrong without asking
    expect(await g.check("u1", { ...item, given: " ?! " }, 0)).toEqual({ ok: false, why: "" });
    expect(calls).toBe(1);
  });

  it("never accepts on an unclear reply", () => {
    expect(cleanCheck({ ok: false, why: "Другое значение" })).toEqual({ ok: false, why: "Другое значение" });
    expect(() => cleanCheck({ ok: "yes" })).toThrow();
    expect(() => cleanCheck(null)).toThrow();
  });

  it("has its own daily limit, separate from generations", async () => {
    let n = 0;
    const f = (async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":false,"why":"нет"}' } }] }))) as unknown as typeof fetch;
    const g = gen(f);
    for (; n < DAILY_CHECKS_PER_USER; n++) await g.check("u1", { ...item, given: `ответ ${n}` }, 0);
    await expect(g.check("u1", { ...item, given: "ещё один" }, 0)).rejects.toMatchObject({ status: 429 });
    // generations are still allowed
    const cards = await gen(reply({ cards: [{ word: "a", translation: "b" }] })).generate("u1", "cards", DOC, 3, "ru", 0);
    expect(cards.kind).toBe("cards");
    // and the next day checks work again
    expect(await g.check("u1", { ...item, given: "завтра" }, 86_400_000)).toEqual({ ok: false, why: "нет" });
  });
});

describe("sentences with translations", () => {
  const words = [{ word: "swim", tr: "плавать", example: "I swim a lot." }, { word: "run", tr: "бегать" }];
  const good = { items: [
    { n: 2, about: "Быстро двигаться ногами.", examples: [{ s: "I run every day.", t: "Я бегаю каждый день." }] },
    { n: 1, about: "Двигаться в воде.", exampleT: "Я много плаваю.", examples: [{ s: "I swim a lot!", t: "повтор" }, { s: "We swim in the sea.", t: "Мы плаваем в море." }, { s: "x", t: "" }] },
  ] };

  it("matches entries by number and drops repeats and half-empty sentences", () => {
    expect(cleanUsage(good, words)).toEqual([
      { about: "Двигаться в воде.", exampleT: "Я много плаваю.", examples: [{ s: "We swim in the sea.", t: "Мы плаваем в море." }] },
      { about: "Быстро двигаться ногами.", examples: [{ s: "I run every day.", t: "Я бегаю каждый день." }] },
    ]);
    expect(cleanUsage({ items: "no" }, words)).toEqual([null, null]);
    expect(cleanUsage(null, words)).toEqual([null, null]);
  });

  it("asks only about words it has not seen, and remembers them for everyone", async () => {
    const prompts: string[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      const p = JSON.parse(String(init.body)).messages[0].content as string;
      prompts.push(p);
      const asked = JSON.parse(p.split("<words>\n")[1].split("\n</words>")[0]) as { n: number; word: string }[];
      const items = asked.map((a) => ({ n: a.n, about: a.word, examples: [{ s: `I ${a.word}.`, t: "Я." }] }));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }] }));
    }) as unknown as typeof fetch;
    const m = new Map<string, string>();
    const g = makeGenerator({ fetch: f, url: "http://ai", key: "k", model: "m", cache: { get: (k) => m.get(k), put: (k, v) => void m.set(k, v) } });
    await g.usage("u1", [words[0]], "en", "ru", 0);
    const r = await g.usage("u2", words, "en", "ru", 0);
    expect(r.items.map((x) => x?.about)).toEqual(["swim", "run"]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("swim");
    await g.usage("u3", words, "en", "ru", 0);
    expect(prompts).toHaveLength(2);
  });
});
