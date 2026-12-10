import { useEffect, useState, type FormEvent } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { addDays, daysLeft, examPlan, examStart, sessionMinutes, startOfDay, type Deck, type ExamPlan } from "@kaytadan/core";
import { db, updateDeck } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "./Sheet";

export const examDate = (date: string) => new Date(examStart(date) ?? 0).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
export const examIn = (left: number): string =>
  left === 0 ? "сегодня" : left === 1 ? "завтра" : left === 2 ? "послезавтра" : `через ${left} ${plural(left, "день", "дня", "дней")}`;
const days = (n: number) => `${n} ${plural(n, "день", "дня", "дней")}`;

/** The local day as the date field writes it. */
function iso(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** What the plan means, in one or two sentences each. */
function explain(p: ExamPlan, total: number): string[] {
  if (p.left === 0) return ["Экзамен сегодня. Повторите то, что осталось на сегодня, и загляните в слабые места."];
  const out: string[] = [];
  const today = Math.min(p.perDay, p.fresh);
  if (!p.fresh) out.push("Новых карточек не осталось, дальше только повторение.");
  else if (p.freshDays <= 1) out.push(`Осталось ${p.fresh} ${plural(p.fresh, "новая карточка", "новые карточки", "новых карточек")}: пройдёте за один день.`);
  else out.push(`Осталось ${p.fresh} ${plural(p.fresh, "новая карточка", "новые карточки", "новых карточек")}: по ${p.perDay} в день, закончите за ${days(p.freshDays)}.`);
  if (today > 40) out.push(`Это много: только на новые уйдёт примерно ${sessionMinutes({ fresh: today, learn: 0, rev: 0 })} минут в день. Начните с главного, а лишние карточки можно удалить.`);
  if (total) out.push(p.left <= p.final ? "До экзамена мало времени, поэтому уже сейчас повторяем всё по кругу." : `В последние ${days(p.final)} каждая карточка покажется ещё раз.`);
  return out;
}

export function ExamSheet({ deck, onClose }: { deck?: Deck; onClose: () => void }) {
  return (
    <Sheet open={!!deck} title="Дата экзамена" onClose={onClose}>
      {deck && <ExamForm deck={deck} onClose={onClose} />}
    </Sheet>
  );
}

function ExamForm({ deck, onClose }: { deck: Deck; onClose: () => void }) {
  const { toast, prefs } = useUi();
  const [date, setDate] = useState(deck.exam ?? "");
  useEffect(() => setDate(deck.exam ?? ""), [deck.exam]);
  const now = Date.now();
  const today = startOfDay(now);
  const data = useLiveQuery(async () => {
    const [cards, reviews] = await Promise.all([
      db.cards.where("deckId").equals(deck.id).filter((c) => !c.deleted).toArray(),
      db.reviews.where("at").aboveOrEqual(today).filter((r) => r.deckId === deck.id && !r.deleted && r.state === "new").count(),
    ]);
    return { cards, newDone: reviews };
  }, [deck.id, today]);
  const left = daysLeft(date, now);
  const plan = data && examPlan(data.cards, now, date, prefs.dailyNew, data.newDone);
  const passed = left !== undefined && left < 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (left === undefined) return toast("Выберите дату");
    if (passed) return toast("Эта дата уже прошла");
    await updateDeck(deck.id, { exam: date });
    toast(`Экзамен ${examDate(date)}. План на день обновлён`);
    onClose();
  };
  const clear = async () => {
    const before = deck.exam;
    await updateDeck(deck.id, { exam: undefined });
    toast("Дата убрана, расписание обычное", { label: "Отменить", run: () => updateDeck(deck.id, { exam: before }) });
    onClose();
  };
  return (
    <form style={{ display: "grid", gap: 14 }} onSubmit={save}>
      <p className="note">Приложение разделит новые карточки по дням и оставит время повторить всё перед экзаменом.</p>
      <div className="field">
        <label htmlFor="ex-date">Когда экзамен по теме «{deck.name}»</label>
        <input id="ex-date" type="date" value={date} min={iso(today)} max={iso(addDays(today, 730))} onChange={(e) => setDate(e.target.value)} />
      </div>
      {passed ? (
        <p className="note">{date === deck.exam ? "Экзамен прошёл, карточки снова идут по обычному расписанию. Выберите новую дату или уберите эту." : "Эта дата уже прошла, выберите другую."}</p>
      ) : plan && left !== undefined ? (
        <div className="exam-plan">
          <b>{left === 0 ? "Сегодня" : `До экзамена ${days(left)}`}</b>
          {explain(plan, data.cards.length).map((t) => <p key={t}>{t}</p>)}
        </div>
      ) : null}
      <button type="submit" className="btn primary" style={{ minHeight: 50 }}>Сохранить</button>
      {deck.exam && <button type="button" className="btn" style={{ minHeight: 46 }} onClick={clear}>Убрать дату</button>}
    </form>
  );
}
