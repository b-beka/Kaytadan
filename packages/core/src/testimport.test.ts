import { describe, expect, it } from "vitest";
import { cleanWrong, editCard, makeCard } from "./cards.ts";
import { mergeCard } from "./sync.ts";
import { isTestTopic, parseTest, rowsToTest, wrongList } from "./testimport.ts";

describe("ready-made tests", () => {
  it("reads <question>/<variant>: the first variant is right", () => {
    const t = `<question> Столица Казахстана?
<variant> Астана
<variant> Алматы
<variant>Шымкент
<question>Пустой вопрос
<variant> только один
<question2> 2 + 2 =
<variant> 4 <variant> 5 <variant> 4`;
    const r = parseTest(t);
    expect(r.items).toEqual([
      { q: "Столица Казахстана?", a: "Астана", wrong: ["Алматы", "Шымкент"] },
      { q: "2 + 2 =", a: "4", wrong: ["5"] },
    ]);
    expect(r.skipped).toBe(1);
  });

  it("reads numbered questions with a marked option or an answer line", () => {
    const t = `1. Какой газ нужен
для дыхания?
A) Азот
*B) Кислород
C) Гелий
2) Год независимости Казахстана
а) 1990
б) 1991 +
в) 1993
3. Самая длинная река?
A. Нил
B. Амазонка
C. Волга
Ответ: А
4. Без ответа
A) да
B) нет`;
    const r = parseTest(t);
    expect(r.items).toEqual([
      { q: "Какой газ нужен для дыхания?", a: "Кислород", wrong: ["Азот", "Гелий"] },
      { q: "Год независимости Казахстана", a: "1991", wrong: ["1990", "1993"] },
      { q: "Самая длинная река?", a: "Нил", wrong: ["Амазонка", "Волга"] },
    ]);
    expect(r.skipped).toBe(1);
  });

  it("uses an answer key at the end and +/- options", () => {
    const t = `1. H2O — это
A) соль
B) вода
2. Сколько континентов?
A) 5
B) 6
C) 7
Ключ к тесту:
1-B, 2-C
Вопрос: Что светит днём?
+ Солнце
- Луна
- Звёзды`;
    const r = parseTest(t);
    expect(r.items.map((i) => [i.q, i.a])).toEqual([
      ["H2O — это", "вода"],
      ["Сколько континентов?", "7"],
      ["Что светит днём?", "Солнце"],
    ]);
    expect(r.items[2].wrong).toEqual(["Луна", "Звёзды"]);
  });

  it("skips a question with several marked options", () => {
    expect(parseTest("1. Выберите числа\n*A) 1\n*B) 2\nC) a").skipped).toBe(1);
  });

  it("reads a table: question, right answer, wrong answers", () => {
    const r = rowsToTest([
      ["Вопрос", "Ответ", "Неверный 1", "Неверный 2"],
      ["Химический символ золота", "Au", "Ag", "Go"],
      ["Без вариантов", "x"],
      ["", ""],
    ]);
    expect(r.items).toEqual([{ q: "Химический символ золота", a: "Au", wrong: ["Ag", "Go"] }]);
    expect(r.skipped).toBe(1);
  });

  it("keeps wrong options on the card through edits and sync", () => {
    expect(cleanWrong(" Ag \n\nAg\nGo ")).toBe("Ag\nGo");
    const c = makeCard("d", { word: "Символ золота", translation: "Au", wrong: "Ag\nGo" }, 1);
    expect(wrongList(c.wrong)).toEqual(["Ag", "Go"]);
    // a form that doesn't show the options leaves them alone
    const e1 = editCard(c, { word: "Символ золота", translation: "Au" }, 2);
    expect(e1.wrong).toBe("Ag\nGo");
    const e2 = editCard(c, { word: "Символ золота", translation: "Au", wrong: "Cu" }, 3);
    expect(e2.wrong).toBe("Cu");
    // another device changed only the translation: both edits survive
    const other = editCard(c, { word: "Символ золота", translation: "Au (aurum)" }, 4);
    const m = mergeCard(e2, other);
    expect([m.wrong, m.translation]).toEqual(["Cu", "Au (aurum)"]);
  });
});

describe("isTestTopic", () => {
  const q = { translation: "a", wrong: "b\nc" }, plain = { translation: "a" };
  it("is a topic where nearly every answered card has its own options", () => {
    expect(isTestTopic([q, q, q, q, plain])).toBe(true);
    expect(isTestTopic([q, q, { wrong: "b" }, { ...plain, deleted: true }])).toBe(true);
    expect(isTestTopic([q, q, plain, plain])).toBe(false);
    expect(isTestTopic([q])).toBe(false);
    expect(isTestTopic([])).toBe(false);
  });
});
