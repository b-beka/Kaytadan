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

/**
 * Example decks have fixed ids, so every device creates the same records and sync merges them
 * instead of showing two copies after signing in on a second device.
 */
const EXAMPLES = [
  { id: "seed-en", name: "English B2 · пример", lang: "en-US", words: ENGLISH },
  { id: "seed-kk", name: "Қазақша · пример", lang: "kk-KZ", words: KAZAKH },
];

/** Adds example decks on the very first launch. */
export async function seedIfFirstRun(): Promise<string | null> {
  if (await db.kv.get("seeded")) return null;
  const now = Date.now();
  const decks = EXAMPLES.map((e, i) => ({ id: e.id, name: e.name, lang: e.lang, createdAt: now + i, updatedAt: now + i }));
  const cards = EXAMPLES.flatMap((e) => e.words.map((w, i) => ({ ...makeCard(e.id, w, now + i), id: `${e.id}-${i}` })));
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
  });
  return decks[0].id;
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
