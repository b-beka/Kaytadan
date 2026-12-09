import { db, makeCard, updateDeck, type WordInput } from "./db";

const ENGLISH: WordInput[] = [
  { word: "ephemeral", ipa: "/ɪˈfem(ə)rəl/", pos: "прил.", translation: "мимолётный, недолговечный", example: "Fame on the internet is often ephemeral." },
  { word: "accurate", ipa: "/ˈækjərət/", pos: "прил.", translation: "точный", example: "The forecast was surprisingly accurate.", falseFriend: "Ложный друг: не «аккуратный»" },
  { word: "resilient", ipa: "/rɪˈzɪliənt/", pos: "прил.", translation: "стойкий, быстро восстанавливающийся", example: "Children are often more resilient than adults." },
  { word: "eventually", ipa: "/ɪˈventʃuəli/", pos: "нареч.", translation: "в конце концов", example: "She eventually found a job she loved.", falseFriend: "Ложный друг: не «эвентуально»" },
  { word: "thorough", ipa: "/ˈθʌrə/", pos: "прил.", translation: "тщательный", example: "The doctor gave him a thorough examination." },
  { word: "to cope with", ipa: "/kəʊp/", pos: "глагол", translation: "справляться с", example: "How do you cope with stress?" },
  { word: "reluctant", ipa: "/rɪˈlʌkt(ə)nt/", pos: "прил.", translation: "неохотный", example: "He was reluctant to admit his mistake." },
  { word: "genuine", ipa: "/ˈdʒenjuɪn/", pos: "прил.", translation: "подлинный, искренний", example: "Her surprise looked genuine." },
  { word: "to procrastinate", ipa: "/prəˈkræstɪneɪt/", pos: "глагол", translation: "откладывать на потом", example: "I always procrastinate when the task is boring." },
  { word: "abundant", ipa: "/əˈbʌndənt/", pos: "прил.", translation: "обильный", example: "Fresh water is abundant in this region." },
];

const KAZAKH: WordInput[] = [
  { word: "сәлем", pos: "межд.", translation: "привет", example: "Сәлем! Қалың қалай?" },
  { word: "рахмет", pos: "межд.", translation: "спасибо", example: "Рахмет, жақсы." },
  { word: "кітап", pos: "сущ.", translation: "книга", example: "Бұл менің кітабым." },
  { word: "су", pos: "сущ.", translation: "вода", example: "Маған су беріңізші." },
  { word: "үй", pos: "сущ.", translation: "дом", example: "Біздің үйіміз үлкен." },
  { word: "достық", pos: "сущ.", translation: "дружба", example: "Достық — үлкен байлық." },
];

const HISTORY: WordInput[] = [
  { word: "Образование Казахского ханства", translation: "1465", example: "Ханство основали Керей и Жанибек." },
  { word: "Начало «Актабан шубырынды» (Годы великого бедствия)", translation: "1723", example: "Массовое бедствие казахов после нашествия джунгар." },
  { word: "Младший жуз принял подданство России", translation: "1731", example: "Присягу принял хан Абулхаир." },
  { word: "Национально-освободительное восстание в Казахстане", translation: "1916", example: "Поводом стал указ о мобилизации на тыловые работы." },
  { word: "Декабрьские события (Желтоқсан) в Алма-Ате", translation: "1986", example: "Выступления молодёжи 16–18 декабря." },
  { word: "Закрытие Семипалатинского ядерного полигона", translation: "29 августа 1991", example: "Полигон работал с 1949 года." },
  { word: "День независимости Республики Казахстан", translation: "16 декабря 1991", example: "Принят закон о государственной независимости." },
  { word: "Введение национальной валюты — тенге", translation: "1993", example: "Тенге введён 15 ноября 1993 года." },
  { word: "Принятие действующей Конституции Казахстана", translation: "1995", example: "Принята на референдуме 30 августа 1995 года." },
  { word: "Перенос столицы из Алматы в Акмолу", translation: "1997", example: "В 1998 году Акмола переименована в Астану." },
];

/**
 * Example decks have fixed ids, so every device creates the same records and sync merges them
 * instead of showing two copies after signing in on a second device.
 */
const EXAMPLES = [
  { id: "seed-en", name: "English B2 · пример", lang: "en-US", words: ENGLISH },
  { id: "seed-kk", name: "Қазақша · пример", lang: "kk-KZ", words: KAZAKH },
  { id: "seed-hist", name: "История Казахстана · даты", lang: "ru-RU", kind: "subject" as const, words: HISTORY },
];
const exampleDeck = (e: (typeof EXAMPLES)[number], at: number) => ({ id: e.id, name: e.name, lang: e.lang, ...(e.kind ? { kind: e.kind } : {}), createdAt: at, updatedAt: at });
const exampleCards = (e: (typeof EXAMPLES)[number], at: number) => e.words.map((w, i) => ({ ...makeCard(e.id, w, at + i), id: `${e.id}-${i}` }));

/** Adds example decks on the very first launch. */
export async function seedIfFirstRun(): Promise<string | null> {
  const now = Date.now();
  if (await db.kv.get("seeded")) return addLaterExamples();
  const decks = EXAMPLES.map((e, i) => exampleDeck(e, now + i));
  const cards = EXAMPLES.flatMap((e) => exampleCards(e, now));
  await db.transaction("rw", db.decks, db.cards, db.kv, async () => {
    // bulkPut: if sync already brought these examples from another device, keep one copy
    if ((await db.decks.where("id").anyOf(decks.map((d) => d.id)).count()) === 0) {
      await db.decks.bulkPut(decks);
      await db.cards.bulkPut(cards);
    }
    await db.kv.put({ key: "seeded", value: true });
    // remembered exactly, so sync can tell untouched examples from words the user added
    await db.kv.put({ key: "seed.decks", value: decks.map((d) => d.id) });
    await db.kv.put({ key: "seed.cards", value: cards.map((c) => c.id) });
    await db.kv.put({ key: "seed.history", value: true });
  });
  return decks[0].id;
}

/** Example decks added in later versions reach people who installed the app before, once. */
async function addLaterExamples(): Promise<null> {
  if (await db.kv.get("seed.history")) return null;
  const ex = EXAMPLES.find((e) => e.id === "seed-hist")!;
  const now = Date.now();
  await db.transaction("rw", db.decks, db.cards, db.kv, async () => {
    if (!(await db.decks.get(ex.id))) {
      const cards = exampleCards(ex, now);
      await db.decks.put(exampleDeck(ex, now));
      await db.cards.bulkPut(cards);
      const ids = async (key: string) => ((await db.kv.get(key))?.value as string[] | undefined) ?? [];
      await db.kv.put({ key: "seed.decks", value: [...(await ids("seed.decks")), ex.id] });
      await db.kv.put({ key: "seed.cards", value: [...(await ids("seed.cards")), ...cards.map((c) => c.id)] });
    }
    await db.kv.put({ key: "seed.history", value: true });
  });
  return null;
}

/**
 * Older versions gave example decks random ids, so an account used on two devices could show each
 * example deck twice. Keeps one copy (the one studied most) and deletes the rest; the deletion syncs.
 */
export async function removeDuplicateExamples(): Promise<number> {
  const decks = (await db.decks.toArray()).filter((d) => !d.deleted);
  const cards = (await db.cards.toArray()).filter((c) => !c.deleted);
  const reviews = await db.reviews.toArray();
  let removed = 0;
  for (const ex of EXAMPLES) {
    const known = new Set(ex.words.map((w) => w.word));
    // a copy counts as an example only if it still holds nothing but example words
    const copies = decks.filter((d) => {
      if (d.name !== ex.name) return false;
      const words = cards.filter((c) => c.deckId === d.id);
      return words.length > 0 && words.every((c) => known.has(c.word));
    });
    if (copies.length < 2) continue;
    const studied = (id: string) => reviews.filter((r) => r.deckId === id && !r.deleted).length;
    copies.sort((a, b) => studied(b.id) - studied(a.id) || a.createdAt - b.createdAt);
    for (const d of copies.slice(1)) {
      await updateDeck(d.id, { deleted: true });
      removed++;
    }
  }
  return removed;
}
