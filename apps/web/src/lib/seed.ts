import { db, makeCard, uid, type WordInput } from "./db";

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

/** Adds example decks on the very first launch. */
export async function seedIfFirstRun(): Promise<string | null> {
  if (await db.kv.get("seeded")) return null;
  const now = Date.now();
  const en = { id: uid(), name: "English B2 · пример", lang: "en-US", createdAt: now, updatedAt: now };
  const kz = { id: uid(), name: "Қазақша · пример", lang: "kk-KZ", createdAt: now + 1, updatedAt: now + 1 };
  const cards = [...ENGLISH.map((w, i) => makeCard(en.id, w, now + i)), ...KAZAKH.map((w, i) => makeCard(kz.id, w, now + i))];
  await db.transaction("rw", db.decks, db.cards, db.kv, async () => {
    await db.decks.bulkAdd([en, kz]);
    await db.cards.bulkAdd(cards);
    await db.kv.put({ key: "seeded", value: true });
    // remembered exactly, so sync can tell untouched examples from words the user added
    await db.kv.put({ key: "seed.decks", value: [en.id, kz.id] });
    await db.kv.put({ key: "seed.cards", value: cards.map((c) => c.id) });
  });
  return en.id;
}
