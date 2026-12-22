import { useCallback, useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { api, ApiError } from "../lib/api";
import { cleanWrong } from "@kaytadan/core";
import { db } from "../lib/db";
import { stamp } from "../lib/clock";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { copyRoomDeck, shareable, updateCopy, type SharedCard } from "../lib/roomDecks";
import { AccessSheet, AudiencePicker, audienceReady, audienceText, type Audience, type Person } from "../components/AccessSheet";
import { TestForm, type TestCard } from "./TestPage";
import { SubHead } from "../components/SubHead";
import { Sheet } from "../components/Sheet";
import { IconBack } from "../components/Icons";

interface RoomLite { id: string; ownerId: string; member: boolean; manage: boolean; members: Person[] }
interface DeckItem { id: string; name: string; rev: number; cards: number; open: number; addedBy: string | null; addedById: string | null; for?: Audience }
type Action = "add" | "edit" | "delete";
interface Proposal {
  id: number; action: Action; cardId: string | null; status: "open" | "accepted" | "rejected" | "withdrawn";
  author: string | null; authorId: string | null; byAdmin: boolean; card: Omit<SharedCard, "id"> | null; current: Omit<SharedCard, "id"> | null;
  yes: number; no: number; myVote: "yes" | "no" | null; createdAt: number; endsAt: number; decidedAt: number | null;
}
interface DeckView { id: string; name: string; rev: number; addedById: string | null; members: number; cards: SharedCard[]; proposals: Proposal[]; for?: Audience }

const failed = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
interface Result { id: string; login: string; me: boolean; right: number; total: number; lastRight: number; lastTotal: number; tries: number }
const KEY = "kaytadan-room-deck";

/** Decks the room shares. Changes to cards are proposed and accepted by a vote. */
export function RoomDecks({ room, onStudy }: { room: RoomLite; onStudy: (deckId: string) => void }) {
  const [openId, setOpenId] = useState<string | null>(() => sessionStorage.getItem(`${KEY}:${room.id}`));
  const open = (id: string | null) => {
    if (id) sessionStorage.setItem(`${KEY}:${room.id}`, id);
    else sessionStorage.removeItem(`${KEY}:${room.id}`);
    setOpenId(id);
  };
  return openId ? <SharedDeck room={room} deckId={openId} onBack={() => open(null)} onStudy={onStudy} /> : <DeckList room={room} onOpen={open} />;
}

function DeckList({ room, onOpen }: { room: RoomLite; onOpen: (id: string) => void }) {
  const [decks, setDecks] = useState<DeckItem[] | null>(null);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [access, setAccess] = useState(false);
  const copies = useLiveQuery(() => db.decks.filter((d) => !d.deleted && d.source?.room === room.id).toArray(), [room.id]);

  const load = useCallback(() => {
    api<{ decks: DeckItem[] }>(`/api/rooms/${room.id}/decks`).then((r) => setDecks(r.decks), (e) => setError(failed(e, "Не удалось загрузить темы")));
  }, [room.id]);
  useEffect(load, [load]);

  return (
    <section className="block-sec">
      {room.member && <button className="btn" onClick={() => setSharing(true)}>Поделиться своей темой</button>}
      {room.manage && !!decks?.length && <button className="btn" onClick={() => setAccess(true)}>Кому видны темы</button>}
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
      {decks && !decks.length && <p className="note">Общих тем пока нет. Поделитесь своей — участники смогут учить её и предлагать исправления.</p>}
      {!!decks?.length && (
        <div className="list">
          {decks.map((d) => {
            const copy = copies?.find((c) => c.source?.deck === d.id);
            return (
              <button className="item board-row room-row" key={d.id} onClick={() => onOpen(d.id)}>
                <span className="who">
                  <b>{d.name}</b>
                  <small>
                    {d.cards} {plural(d.cards, "карточка", "карточки", "карточек")} · от {d.addedBy ?? "удалённого аккаунта"}
                    {room.manage && d.for && ` · ${audienceText(d.for)}`}
                    {copy && (copy.source!.rev < d.rev ? " · есть обновление" : " · у вас")}
                  </small>
                </span>
                {d.open > 0 ? <span className="badge" title="Открытые голосования">{d.open}</span> : <span className="chev" aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
      <small className="note">
        Исправления карточек принимаются голосованием 3 дня: нужно, чтобы «за» было больше половины проголосовавших
        (если предложил админ комнаты — больше 30%) и хотя бы 3 голоса. Если «за» больше половины всей комнаты, правка принимается сразу.
      </small>
      <AccessSheet open={access} roomId={room.id} decks={decks ?? []} people={room.members} start={decks?.length === 1 ? [decks[0].id] : []} onClose={() => setAccess(false)} onSaved={load} />
      <ShareSheet open={sharing} room={room} onClose={() => setSharing(false)} onDone={(id) => { setSharing(false); onOpen(id); }} />
    </section>
  );
}

function ShareSheet({ open, room, onClose, onDone }: { open: boolean; room: RoomLite; onClose: () => void; onDone: (id: string) => void }) {
  const { toast } = useUi();
  const decks = useLiveQuery(() => db.decks.filter((d) => !d.deleted && !d.source).toArray(), []);
  const roomId = room.id;
  const [pick, setPick] = useState("");
  const [audience, setAudience] = useState<Audience>(null);
  const [busy, setBusy] = useState(false);
  const count = useLiveQuery(async () => (pick ? db.cards.where("deckId").equals(pick).filter((c) => !c.deleted).count() : 0), [pick]);
  useEffect(() => {
    if (open) setAudience(null);
  }, [open]);
  useEffect(() => {
    if (open && decks?.length && !decks.some((d) => d.id === pick)) setPick(decks[0].id);
  }, [open, decks, pick]);

  const share = async () => {
    const deck = decks?.find((d) => d.id === pick);
    if (!deck) return;
    setBusy(true);
    try {
      const cards = await db.cards.where("deckId").equals(deck.id).filter((c) => !c.deleted).sortBy("createdAt");
      if (!cards.length) throw new Error("В этой теме нет карточек");
      const r = await api<{ id: string }>(`/api/rooms/${roomId}/decks`, {
        body: { name: deck.name, ...(deck.lang ? { lang: deck.lang } : {}), ...(deck.kind ? { kind: deck.kind } : {}), cards: cards.map(shareable), ...(audience ? { for: audience } : {}) },
      });
      // the person's own deck becomes their copy, so they keep their progress and get the room's changes
      try {
        const shared = await api<{ cards: SharedCard[]; rev: number }>(`/api/rooms/${roomId}/decks/${r.id}/changes`);
        await db.transaction("rw", db.decks, db.cards, async () => {
          const t = stamp();
          for (const [i, c] of cards.entries()) if (shared.cards[i]) await db.cards.update(c.id, { origin: `room:${shared.cards[i].id}`, updatedAt: t });
          await db.decks.update(deck.id, { source: { room: roomId, deck: r.id, rev: shared.rev }, updatedAt: t });
        });
      } catch {
        /* sharing worked; the link to the copy can be made later by "Учить эту тему" */
      }
      toast(`Тема «${deck.name}» теперь в комнате`);
      onDone(r.id);
    } catch (e) {
      toast(failed(e, (e as Error).message || "Не получилось поделиться"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="Поделиться темой" onClose={onClose}>
      {decks && !decks.length ? (
        <p className="note">Нет своих тем, которыми можно поделиться.</p>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          <div className="field">
            <label htmlFor="share-deck">Тема</label>
            <select id="share-deck" value={pick} onChange={(e) => setPick(e.target.value)}>
              {decks?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <span className="note">
              {count ?? 0} {plural(count ?? 0, "карточка", "карточки", "карточек")}. В комнату уйдут слова, переводы, примеры и заметки — без картинок, записей и вашего прогресса.
            </span>
          </div>
          {room.manage && <AudiencePicker people={room.members} value={audience} onChange={setAudience} />}
          <button className="btn primary" disabled={busy || !count || !audienceReady(audience)} onClick={share}>{busy ? "Отправляем…" : "Поделиться"}</button>
        </div>
      )}
    </Sheet>
  );
}

const left = (t: number) => {
  const h = Math.max(0, Math.ceil((t - Date.now()) / 3_600_000));
  return h >= 24 ? `ещё ${Math.ceil(h / 24)} ${plural(Math.ceil(h / 24), "день", "дня", "дней")}` : `ещё ${h} ч`;
};
const STATUS: Record<Proposal["status"], string> = { open: "идёт голосование", accepted: "принято", rejected: "отклонено", withdrawn: "отозвано" };
const line = (c: Omit<SharedCard, "id"> | null) => (c ? [c.word, c.translation].filter(Boolean).join(" — ") : "");

function SharedDeck({ room, deckId, onBack, onStudy }: { room: RoomLite; deckId: string; onBack: () => void; onStudy: (deckId: string) => void }) {
  const { user } = useAccount();
  const { toast } = useUi();
  const [deck, setDeck] = useState<DeckView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<SharedCard | "new" | null>(null);
  const [filter, setFilter] = useState("");
  const [access, setAccess] = useState(false);
  const copy = useLiveQuery(() => db.decks.filter((d) => !d.deleted && d.source?.deck === deckId).first(), [deckId]);

  const load = useCallback(async () => {
    try {
      setDeck(await api<DeckView>(`/api/rooms/${room.id}/decks/${deckId}`));
      setError("");
    } catch (e) {
      setError(failed(e, "Не удалось открыть тему"));
    }
  }, [room.id, deckId]);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      if (done) toast(done);
      await load();
    } catch (e) {
      toast(failed(e, "Не получилось"));
    } finally {
      setBusy(false);
    }
  };
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const loadResults = useCallback(
    () => api<{ rows: Result[] }>(`/api/rooms/${room.id}/decks/${deckId}/results`).then((r) => setResults(r.rows), () => undefined),
    [room.id, deckId],
  );
  useEffect(() => {
    loadResults();
  }, [loadResults]);
  // the person's own cards made from this topic: a mistake in the test goes to their "Слабые места"
  const mine = useLiveQuery(async () => (copy ? db.cards.where("deckId").equals(copy.id).filter((c) => !c.deleted && !!c.origin).toArray() : []), [copy?.id]);
  const testCards = useMemo<TestCard[]>(() => {
    const own = new Map((mine ?? []).map((c) => [c.origin, c.id]));
    return (deck?.cards ?? []).map((c) => ({ ...c, id: own.get(`room:${c.id}`) }));
  }, [deck, mine]);
  const saveResult = async (right: number, total: number) => {
    if (!room.member) return;
    try {
      await api(`/api/rooms/${room.id}/decks/${deckId}/results`, { body: { right, total } });
      await loadResults();
    } catch (e) {
      toast(failed(e, "Результат не сохранился: нет связи с сервером"));
    }
  };
  const vote = (p: Proposal, yes: boolean) =>
    run(async () => {
      const r = await api<{ status: Proposal["status"] }>(`/api/rooms/${room.id}/proposals/${p.id}/vote`, { body: { yes } });
      toast(r.status === "accepted" ? "Голос учтён — правка принята" : r.status === "rejected" ? "Голос учтён — правка отклонена" : "Голос учтён");
    });
  const study = () =>
    run(async () => {
      if (copy) {
        if (copy.source!.rev < (deck?.rev ?? 0)) {
          const r = await updateCopy(copy.id);
          toast(r.added + r.changed + r.removed ? `Тема обновлена: +${r.added}, изменено ${r.changed}, убрано ${r.removed}` : "Тема обновлена");
        }
        onStudy(copy.id);
      } else {
        const id = await copyRoomDeck(room.id, deckId);
        toast("Тема добавлена к вашим");
        onStudy(id);
      }
    });

  if (error) return (
    <section className="block-sec">
      <button className="link-btn" onClick={onBack} style={{ justifySelf: "start" }}>← К темам комнаты</button>
      <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>
    </section>
  );
  if (!deck) return <p className="note">Загружаем…</p>;

  const open = deck.proposals.filter((p) => p.status === "open");
  const done = deck.proposals.filter((p) => p.status !== "open").slice(0, 10);
  const q = filter.trim().toLowerCase();
  const cards = q ? deck.cards.filter((c) => `${c.word} ${c.translation ?? ""}`.toLowerCase().includes(q)) : deck.cards;
  if (testing) return (
    <div className="test-page">
      <SubHead title="Тест" note={deck.name} onBack={() => setTesting(false)} />
      <TestForm given={testCards} onLogin={() => setTesting(false)} onResult={saveResult} />
    </div>
  );
  const canRemove = deck.addedById === user?.id || room.manage;
  const outdated = copy && copy.source!.rev < deck.rev;

  return (
    <div className="friends">
      <div className="room-head sub">
        <button className="icon-btn" onClick={onBack} aria-label="К темам комнаты"><IconBack /></button>
        <div className="t">
          <b>{deck.name}</b>
          <small>{deck.cards.length} {plural(deck.cards.length, "карточка", "карточки", "карточек")}{room.manage && ` · ${audienceText(deck.for ?? null)}`}</small>
        </div>
        {room.manage && <button className="link-btn" onClick={() => setAccess(true)}>Кому видно</button>}
      </div>

      <section className="block-sec">
        <button className="btn primary" disabled={busy} onClick={study}>
          {!copy ? "Учить эту тему" : outdated ? "Обновить и учить" : "Учить (тема уже у вас)"}
        </button>
        <small className="note">
          {!copy
            ? "Тема появится среди ваших, прогресс будет ваш собственный."
            : outdated
              ? "Комната приняла новые правки. Обновление сохранит ваш прогресс."
              : "Принятые правки можно будет подтянуть этой же кнопкой."}
        </small>
        <button className="btn" onClick={() => setTesting(true)}>Пройти тест</button>
      </section>

      <section className="block-sec">
        <div className="label">Результаты теста</div>
        {results.length ? (
          <div className="list board">
            {results.map((r, i) => (
              <div className={`item board-row ${r.me ? "me" : ""}`} key={r.id}>
                <span className="place num">{i + 1}</span>
                <span className="who">
                  <b>{r.login}{r.me && <small> · вы</small>}</b>
                  <small>{r.right} из {r.total}{r.tries > 1 && ` · ${r.tries} ${plural(r.tries, "попытка", "попытки", "попыток")}, последняя ${Math.round((r.lastRight / r.lastTotal) * 100)}%`}</small>
                </span>
                <span className="pts num">{Math.round((r.right / r.total) * 100)}%</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="note">Тест пока никто не проходил.</p>
        )}
        <small className="note">Показан лучший результат. Его видят все, кому открыта тема, но если человек скрыл свой прогресс, его результат виден только ему.</small>
      </section>

      {!!open.length && (
        <section className="block-sec">
          <div className="label">Голосование · {open.length}</div>
          <div className="list">
            {open.map((p) => <ProposalRow key={p.id} p={p} mine={p.authorId === user?.id} canVote={room.member} busy={busy} onVote={vote}
              onWithdraw={() => run(() => api(`/api/rooms/${room.id}/proposals/${p.id}/withdraw`, { body: {} }), "Предложение отозвано")} />)}
          </div>
        </section>
      )}

      <section className="block-sec">
        <div className="label">Карточки</div>
        {deck.cards.length > 8 && (
          <input className="search-in" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Найти карточку" aria-label="Найти карточку" />
        )}
        <div className="list">
          {cards.slice(0, 300).map((c) => (
            <button className="item board-row room-row" key={c.id} onClick={() => setEdit(c)} disabled={!room.member}>
              <span className="who"><b>{c.word}</b>{c.translation && <small>{c.translation}</small>}</span>
              {room.member && <span className="chev" aria-hidden />}
            </button>
          ))}
        </div>
        {cards.length > 300 && <small className="note">Показаны первые 300 — уточните поиск.</small>}
        {room.member && <button className="btn" onClick={() => setEdit("new")}>Предложить новую карточку</button>}
        {room.member && <small className="note">Нажмите на карточку, чтобы предложить исправление или удаление.</small>}
      </section>

      {!!done.length && (
        <section className="block-sec">
          <div className="label">Решено за неделю</div>
          <div className="list">
            {done.map((p) => (
              <div className="item proposal" key={p.id}>
                <div className="p-top"><span className={`p-status ${p.status}`}>{STATUS[p.status]}</span><small>{p.author ?? "—"} · за {p.yes}, против {p.no}</small></div>
                <div className="p-what">{actionText(p)}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {canRemove && (
        <button className="btn danger" disabled={busy}
          onClick={() => confirm(`Убрать тему «${deck.name}» из комнаты? Копии у участников останутся.`) && run(async () => { await api(`/api/rooms/${room.id}/decks/${deckId}/delete`, { body: {} }); onBack(); }, "Тема убрана из комнаты")}>
          Убрать тему из комнаты
        </button>
      )}

      <AccessSheet open={access} roomId={room.id} decks={[deck]} people={room.members} start={[deck.id]} onClose={() => setAccess(false)} onSaved={load} />
      <CardSheet
        card={edit}
        onClose={() => setEdit(null)}
        onPropose={(body, msg) => run(async () => {
          const r = await api<{ status: Proposal["status"] }>(`/api/rooms/${room.id}/decks/${deckId}/proposals`, { body });
          setEdit(null);
          toast(r.status === "accepted" ? "Правка сразу принята" : msg);
        })}
        busy={busy}
      />
    </div>
  );
}

function actionText(p: Proposal) {
  if (p.action === "add") return <>Добавить: <b>{line(p.card)}</b></>;
  if (p.action === "delete") return <>Удалить: <b>{line(p.current) || "карточку"}</b></>;
  const changes: string[] = [];
  const before = p.current ?? { word: "" };
  const after = p.card ?? { word: "" };
  const names: Record<string, string> = { word: "слово", translation: "перевод", example: "пример", note: "заметка", ipa: "транскрипция", pos: "часть речи", wrong: "неверные варианты" };
  for (const f of Object.keys(names) as (keyof typeof names)[]) {
    const a = (before as Record<string, string | undefined>)[f] ?? "";
    const b = (after as Record<string, string | undefined>)[f] ?? "";
    if (a !== b) changes.push(`${names[f]}: «${a.replace(/\n/g, ", ") || "—"}» → «${b.replace(/\n/g, ", ") || "—"}»`);
  }
  return <>Изменить <b>{after.word}</b>{changes.length ? <span className="p-diff">{changes.join("; ")}</span> : null}</>;
}

function ProposalRow({ p, mine, canVote, busy, onVote, onWithdraw }: {
  p: Proposal; mine: boolean; canVote: boolean; busy: boolean; onVote: (p: Proposal, yes: boolean) => void; onWithdraw: () => void;
}) {
  return (
    <div className="item proposal">
      <div className="p-top">
        <small>{mine ? "вы" : (p.author ?? "—")}{p.byAdmin ? " · админ" : ""} · {left(p.endsAt)}</small>
        <small className="num">за {p.yes} · против {p.no}</small>
      </div>
      <div className="p-what">{actionText(p)}</div>
      {canVote && (
        <div className="p-acts">
          <button className={`chip ${p.myVote === "yes" ? "on" : ""}`} aria-pressed={p.myVote === "yes"} disabled={busy} onClick={() => onVote(p, true)}>За</button>
          <button className={`chip ${p.myVote === "no" ? "on" : ""}`} aria-pressed={p.myVote === "no"} disabled={busy} onClick={() => onVote(p, false)}>Против</button>
          {mine && <button className="link-btn" disabled={busy} onClick={onWithdraw}>Отозвать</button>}
        </div>
      )}
    </div>
  );
}

const EMPTY = { word: "", translation: "", example: "", note: "", wrong: "" };

function CardSheet({ card, onClose, onPropose, busy }: {
  card: SharedCard | "new" | null; onClose: () => void; busy: boolean;
  onPropose: (body: object, msg: string) => void;
}) {
  const [f, setF] = useState(EMPTY);
  useEffect(() => {
    if (card && card !== "new") setF({ word: card.word, translation: card.translation ?? "", example: card.example ?? "", note: card.note ?? "", wrong: card.wrong ?? "" });
    else setF(EMPTY);
  }, [card]);
  const isNew = card === "new";
  const orig = card && card !== "new" ? card : null;
  // fields the form does not show (transcription, part of speech) travel unchanged
  const payload = () => {
    const out: Record<string, string> = { word: f.word.trim() };
    if (orig?.ipa) out.ipa = orig.ipa;
    if (orig?.pos) out.pos = orig.pos;
    for (const k of ["translation", "example", "note"] as const) if (f[k].trim()) out[k] = f[k].trim();
    const wrong = cleanWrong(f.wrong);
    if (wrong) out.wrong = wrong;
    return out;
  };
  const changed = orig ? ((["word", "translation", "example", "note"] as const).some((k) => f[k].trim() !== (orig[k] ?? "")) || (cleanWrong(f.wrong) ?? "") !== (orig.wrong ?? "")) : !!f.word.trim();
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  return (
    <Sheet open={!!card} title={isNew ? "Новая карточка" : "Предложить правку"} onClose={onClose}>
      <form
        style={{ display: "grid", gap: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!f.word.trim() || !changed) return;
          onPropose(isNew ? { action: "add", card: payload() } : { action: "edit", cardId: orig!.id, card: payload() }, "Предложение отправлено на голосование");
        }}
      >
        <div className="field"><label htmlFor="sc-word">Слово или вопрос</label><input id="sc-word" value={f.word} maxLength={500} onChange={set("word")} /></div>
        <div className="field"><label htmlFor="sc-tr">Перевод или ответ</label><input id="sc-tr" value={f.translation} maxLength={2000} onChange={set("translation")} /></div>
        <div className="field"><label htmlFor="sc-ex">Пример</label><textarea className="plain" id="sc-ex" value={f.example} maxLength={2000} rows={2} onChange={set("example")} /></div>
        <div className="field">
          <label htmlFor="sc-wrong">Неверные варианты для теста</label>
          <textarea className="plain" id="sc-wrong" value={f.wrong} maxLength={2000} rows={2} onChange={set("wrong")} placeholder="по одному в строке" />
        </div>
        <div className="field"><label htmlFor="sc-note">Заметка</label><textarea className="plain" id="sc-note" value={f.note} maxLength={2000} rows={2} onChange={set("note")} /></div>
        <button className="btn primary" disabled={busy || !f.word.trim() || !changed}>{isNew ? "Предложить добавить" : "Предложить правку"}</button>
        {orig && (
          <button type="button" className="btn danger" disabled={busy}
            onClick={() => onPropose({ action: "delete", cardId: orig.id }, "Предложение удалить отправлено на голосование")}>
            Предложить удалить
          </button>
        )}
        <span className="note">Изменение вступит в силу, когда комната за него проголосует.</span>
      </form>
    </Sheet>
  );
}
