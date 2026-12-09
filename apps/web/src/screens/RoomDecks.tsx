import { useCallback, useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { api, ApiError } from "../lib/api";
import { cleanWrong } from "@kaytadan/core";
import { db } from "../lib/db";
import { stamp } from "../lib/clock";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { copyRoomDeck, shareable, updateCopy, type SharedCard } from "../lib/roomDecks";
import { Sheet } from "../components/Sheet";
import { IconBack } from "../components/Icons";

interface RoomLite { id: string; ownerId: string; member: boolean; manage: boolean }
interface DeckItem { id: string; name: string; rev: number; cards: number; open: number; addedBy: string | null; addedById: string | null }
type Action = "add" | "edit" | "delete";
interface Proposal {
  id: number; action: Action; cardId: string | null; status: "open" | "accepted" | "rejected" | "withdrawn";
  author: string | null; authorId: string | null; byAdmin: boolean; card: Omit<SharedCard, "id"> | null; current: Omit<SharedCard, "id"> | null;
  yes: number; no: number; myVote: "yes" | "no" | null; createdAt: number; endsAt: number; decidedAt: number | null;
}
interface DeckView { id: string; name: string; rev: number; addedById: string | null; members: number; cards: SharedCard[]; proposals: Proposal[] }

const failed = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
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
  const copies = useLiveQuery(() => db.decks.filter((d) => !d.deleted && d.source?.room === room.id).toArray(), [room.id]);

  const load = useCallback(() => {
    api<{ decks: DeckItem[] }>(`/api/rooms/${room.id}/decks`).then((r) => setDecks(r.decks), (e) => setError(failed(e, "Не удалось загрузить колоды")));
  }, [room.id]);
  useEffect(load, [load]);

  return (
    <section className="block-sec">
      {room.member && <button className="btn" onClick={() => setSharing(true)}>Поделиться своей колодой</button>}
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
      {decks && !decks.length && <p className="note">Общих колод пока нет. Поделитесь своей — участники смогут учить её и предлагать исправления.</p>}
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
      <ShareSheet open={sharing} roomId={room.id} onClose={() => setSharing(false)} onDone={(id) => { setSharing(false); onOpen(id); }} />
    </section>
  );
}

function ShareSheet({ open, roomId, onClose, onDone }: { open: boolean; roomId: string; onClose: () => void; onDone: (id: string) => void }) {
  const { toast } = useUi();
  const decks = useLiveQuery(() => db.decks.filter((d) => !d.deleted && !d.source).toArray(), []);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const count = useLiveQuery(async () => (pick ? db.cards.where("deckId").equals(pick).filter((c) => !c.deleted).count() : 0), [pick]);
  useEffect(() => {
    if (open && decks?.length && !decks.some((d) => d.id === pick)) setPick(decks[0].id);
  }, [open, decks, pick]);

  const share = async () => {
    const deck = decks?.find((d) => d.id === pick);
    if (!deck) return;
    setBusy(true);
    try {
      const cards = await db.cards.where("deckId").equals(deck.id).filter((c) => !c.deleted).sortBy("createdAt");
      if (!cards.length) throw new Error("В этой колоде нет карточек");
      const r = await api<{ id: string }>(`/api/rooms/${roomId}/decks`, {
        body: { name: deck.name, ...(deck.lang ? { lang: deck.lang } : {}), ...(deck.kind ? { kind: deck.kind } : {}), cards: cards.map(shareable) },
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
        /* sharing worked; the link to the copy can be made later by "Учить эту колоду" */
      }
      toast(`Колода «${deck.name}» теперь в комнате`);
      onDone(r.id);
    } catch (e) {
      toast(failed(e, (e as Error).message || "Не получилось поделиться"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="Поделиться колодой" onClose={onClose}>
      {decks && !decks.length ? (
        <p className="note">Нет своих колод, которыми можно поделиться.</p>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          <div className="field">
            <label htmlFor="share-deck">Колода</label>
            <select id="share-deck" value={pick} onChange={(e) => setPick(e.target.value)}>
              {decks?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <span className="note">
              {count ?? 0} {plural(count ?? 0, "карточка", "карточки", "карточек")}. В комнату уйдут слова, переводы, примеры и заметки — без картинок, записей и вашего прогресса.
            </span>
          </div>
          <button className="btn primary" disabled={busy || !count} onClick={share}>{busy ? "Отправляем…" : "Поделиться"}</button>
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
  const copy = useLiveQuery(() => db.decks.filter((d) => !d.deleted && d.source?.deck === deckId).first(), [deckId]);

  const load = useCallback(async () => {
    try {
      setDeck(await api<DeckView>(`/api/rooms/${room.id}/decks/${deckId}`));
      setError("");
    } catch (e) {
      setError(failed(e, "Не удалось открыть колоду"));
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
          toast(r.added + r.changed + r.removed ? `Колода обновлена: +${r.added}, изменено ${r.changed}, убрано ${r.removed}` : "Колода обновлена");
        }
        onStudy(copy.id);
      } else {
        const id = await copyRoomDeck(room.id, deckId);
        toast("Колода добавлена к вашим");
        onStudy(id);
      }
    });

  if (error) return (
    <section className="block-sec">
      <button className="link-btn" onClick={onBack} style={{ justifySelf: "start" }}>← К колодам комнаты</button>
      <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>
    </section>
  );
  if (!deck) return <p className="note">Загружаем…</p>;

  const open = deck.proposals.filter((p) => p.status === "open");
  const done = deck.proposals.filter((p) => p.status !== "open").slice(0, 10);
  const q = filter.trim().toLowerCase();
  const cards = q ? deck.cards.filter((c) => `${c.word} ${c.translation ?? ""}`.toLowerCase().includes(q)) : deck.cards;
  const canRemove = deck.addedById === user?.id || room.manage;
  const outdated = copy && copy.source!.rev < deck.rev;

  return (
    <div className="friends">
      <div className="room-head sub">
        <button className="icon-btn" onClick={onBack} aria-label="К колодам комнаты"><IconBack /></button>
        <div className="t">
          <b>{deck.name}</b>
          <small>{deck.cards.length} {plural(deck.cards.length, "карточка", "карточки", "карточек")}</small>
        </div>
      </div>

      <section className="block-sec">
        <button className="btn primary" disabled={busy} onClick={study}>
          {!copy ? "Учить эту колоду" : outdated ? "Обновить и учить" : "Учить (колода уже у вас)"}
        </button>
        <small className="note">
          {!copy
            ? "Колода появится среди ваших, прогресс будет ваш собственный."
            : outdated
              ? "Комната приняла новые правки. Обновление сохранит ваш прогресс."
              : "Принятые правки можно будет подтянуть этой же кнопкой."}
        </small>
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
          onClick={() => confirm(`Убрать колоду «${deck.name}» из комнаты? Копии у участников останутся.`) && run(async () => { await api(`/api/rooms/${room.id}/decks/${deckId}/delete`, { body: {} }); onBack(); }, "Колода убрана из комнаты")}>
          Убрать колоду из комнаты
        </button>
      )}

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
