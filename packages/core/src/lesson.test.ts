import { describe, expect, it } from "vitest";
import { checkNumber, inLang, isLesson, isValidRecord, makeCard, mergeCard, parseNumber, tickets, translated, type Lesson } from "./index.ts";

const lesson: Lesson = {
  ticket: 4, n: 3,
  ru: { word: "Найдите корень", translation: "x ≈ 2.09" },
  explain: { en: "Halve the interval", ru: "Делим отрезок пополам" },
  practice: { task: { en: "Find", ru: "Найдите" }, fields: [{ label: { en: "x", ru: "x" }, answer: 2.0946, tol: 0.001 }], solution: { en: "…", ru: "…" } },
};

describe("course lessons", () => {
  it("reads numbers the way people type them", () => {
    expect(parseNumber("1,5")).toBe(1.5);
    expect(parseNumber(" −0.25 ")).toBe(-0.25);
    expect(parseNumber("3/4")).toBe(0.75);
    expect(parseNumber("≈ 2.09")).toBe(2.09);
    expect(parseNumber("1e-4")).toBe(0.0001);
    expect(parseNumber("abc")).toBeNull();
    expect(parseNumber("1/0")).toBeNull();
    expect(checkNumber("2,095", lesson.practice!.fields[0])).toBe(true);
    expect(checkNumber("2.1", lesson.practice!.fields[0])).toBe(false);
  });

  it("shows a card in Russian or English and keeps its lesson through sync", () => {
    const card = { ...makeCard("d", { word: "Find the root", translation: "x ≈ 2.09" }, 1), lesson };
    expect(inLang(card, "ru").word).toBe("Найдите корень");
    expect(inLang(card, "en").word).toBe("Find the root");
    expect(inLang({ word: "a", translation: "b" }, "ru").word).toBe("a");
    // a course in one language (Kazakh): the "Russian" version is the same text, nothing to switch
    const kk = { word: "Сұрақ", translation: "Жауап", lesson: { ticket: 1, n: 1, ru: { word: "Сұрақ", translation: "Жауап" } } };
    expect(translated(kk)).toBe(false);
    expect(inLang(kk, "ru")).toBe(kk);
    expect(translated(card)).toBe(true);
    expect(isLesson(lesson)).toBe(true);
    expect(isLesson({ ...lesson, practice: { ...lesson.practice, fields: [{ label: "x", answer: 1, tol: 0 }] } })).toBe(false);
    expect(isValidRecord("card", card.id, card)).toBe(true);
    expect(isValidRecord("card", card.id, { ...card, lesson: { ticket: "x" } })).toBe(false);
    const plain = { ...card, lesson: undefined, updatedAt: 5 };
    expect(mergeCard(plain, card).lesson).toEqual(lesson);
    expect(mergeCard(card, plain).lesson).toEqual(lesson);
  });

  it("groups cards into tickets in order", () => {
    const c = (ticket: number, n: number) => ({ lesson: { ...lesson, ticket, n } });
    expect(tickets([c(2, 2), c(1, 1), c(2, 1), { lesson: undefined }]).map((t) => [t.ticket, t.cards.map((x) => x.lesson!.n)])).toEqual([[1, [1]], [2, [1, 2]]]);
  });
});
