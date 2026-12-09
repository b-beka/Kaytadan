import { useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { startOfDay, type Card, type Deck } from "@kaytadan/core";
import { db, updateDeck } from "../lib/db";
import { plural, useUi } from "../lib/ui";
import { useEnrich } from "../lib/enrich";
import { IconDoc, IconDownload, IconMore, IconPlus, IconSearch, IconTest } from "../components/Icons";

interface Props {
  onOpen: (deck: Deck) => void;
  onNewDeck: () => void;
  onEditDeck: (deck: Deck) => void;
  onImport: () => void;
  onFromDoc: () => void;
  onTest: () => void;
  onEnrich: () => void;
}

export function Decks({ onOpen, onNewDeck, onEditDeck, onImport, onFromDoc, onTest, onEnrich }: Props) {
  const { prefs } = useUi();
  const enrich = useEnrich();
  const enrichText = [
    enrich.working ? `ищем «${enrich.working}»` : enrich.waiting ? `${enrich.waiting} в очереди` : "",
    enrich.open.length ? `${enrich.open.length} ${plural(enrich.open.length, "исправление", "исправления", "исправлений")} на проверку` : "",
  ].filter(Boolean).join(" · ");
  const decks = useLiveQuery(() => db.decks.toArray(), []);
  const cards = useLiveQuery(() => db.cards.toArray(), []);
  const dayStart = startOfDay(Date.now());
  const todayNew = useLiveQuery(
    () => db.reviews.where("at").aboveOrEqual(dayStart).filter((r) => r.state === "new" && !r.deleted).toArray(),
    [dayStart],
  );
  const [q, setQ] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const now = Date.now();
  const endOfDay = dayStart + 86_400_000;
  const newDone = new Map<string, number>();
  for (const r of todayNew ?? []) newDone.set(r.deckId, (newDone.get(r.deckId) ?? 0) + 1);
  const byDeck = new Map<string, Card[]>();
  for (const c of cards ?? []) {
    if (c.deleted) continue;
    const list = byDeck.get(c.deckId) ?? [];
    list.push(c);
    byDeck.set(c.deckId, list);
  }
  const statsOf = (id: string) => {
    const list = byDeck.get(id) ?? [];
    const learnDue = list.filter((c) => c.state === "learn" && c.due <= now).length;
    const revDue = list.filter((c) => c.state === "rev" && c.due < endOfDay).length;
    const fresh = Math.min(Math.max(0, prefs.dailyNew - (newDone.get(id) ?? 0)), list.filter((c) => c.state === "new").length);
    const known = list.filter((c) => c.state === "rev").length;
    return { total: list.length, due: learnDue + revDue + fresh, progress: list.length ? known / list.length : 0 };
  };

  const live = (decks ?? []).filter((d) => !d.deleted).sort((a, b) => a.createdAt - b.createdAt);
  const match = (d: Deck) => d.name.toLowerCase().includes(q.trim().toLowerCase());
  const active = live.filter((d) => !d.archived && match(d));
  const archived = live.filter((d) => d.archived && match(d));

  return (
    <>
      <div className="scr-head">
        <h2>Колоды</h2>
        <div className="acts">
          <button className="icon-btn" onClick={onTest} aria-label="Тренировки и тест" title="Тренировки и тест">
            <IconTest />
          </button>
          <button className="icon-btn" onClick={onFromDoc} aria-label="Карточки и тест из документа" title="Из документа">
            <IconDoc />
          </button>
          <button className="icon-btn" onClick={onImport} aria-label="Импорт слов и тестов" title="Импорт слов и тестов">
            <IconDownload />
          </button>
          <button className="icon-btn" onClick={onNewDeck} aria-label="Новая колода">
            <IconPlus width={18} height={18} />
          </button>
        </div>
      </div>
      {enrich.available && enrichText && (
        <button className="banner" onClick={onEnrich}>
          <span>
            <b>Дополнение слов</b>
            <small>{enrichText}</small>
          </span>
          <span className="chev" aria-hidden="true" />
        </button>
      )}
      <label className="search">
        <IconSearch />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск колоды" aria-label="Поиск колоды" />
      </label>

      {decks && !live.length ? (
        <div className="empty-state" style={{ height: "auto", paddingTop: 40 }}>
          <h3>Колод пока нет</h3>
          <p>Создайте колоду или импортируйте слова из Excel, CSV или простого текста.</p>
          <button className="btn primary" style={{ minWidth: 220 }} onClick={onNewDeck}>Новая колода</button>
          <button className="btn" style={{ minWidth: 220 }} onClick={onImport}>Импорт слов или теста</button>
        </div>
      ) : (
        <>
          <div className="list">
            {active.map((d) => (
              <DeckRow key={d.id} deck={d} stats={statsOf(d.id)} onOpen={() => onOpen(d)} onEdit={() => onEditDeck(d)} />
            ))}
            {!active.length && q && <p className="muted" style={{ textAlign: "center", padding: "24px 0" }}>Ничего не нашлось</p>}
          </div>
          {active.length > 0 && <p className="hint-line">Чтобы изменить или удалить колоду, нажмите ⋯ или смахните её влево</p>}
          {archived.length > 0 && (
            <>
              <button className="section-toggle" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
                {showArchived ? "▾" : "▸"} Архив · {archived.length}
              </button>
              {showArchived && (
                <div className="list">
                  {archived.map((d) => (
                    <DeckRow key={d.id} deck={d} stats={statsOf(d.id)} onOpen={() => onOpen(d)} onEdit={() => onEditDeck(d)} />
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

function Ring({ p }: { p: number }) {
  const c = 2 * Math.PI * 18;
  return (
    <svg className="ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle className="bgc" cx="22" cy="22" r="18" />
      <circle className="fg" cx="22" cy="22" r="18" strokeDasharray={c} strokeDashoffset={c * (1 - p)} />
      <text x="22" y="26" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">{Math.round(p * 100)}</text>
    </svg>
  );
}

const OPEN_X = -216;

function DeckRow({ deck, stats, onOpen, onEdit }: {
  deck: Deck; stats: { total: number; due: number; progress: number }; onOpen: () => void; onEdit: () => void;
}) {
  const { toast, haptic } = useUi();
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const g = useRef({ x0: 0, y0: 0, dx: 0, active: false, horiz: null as boolean | null });

  const setX = (x: number) => rowRef.current && (rowRef.current.style.transform = x ? `translateX(${x}px)` : "");
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".row-more")) return; // the "⋯" button handles its own click
    g.current = { x0: e.clientX, y0: e.clientY, dx: 0, active: true, horiz: null };
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = g.current;
    if (!s.active) return;
    const mx = e.clientX - s.x0, my = e.clientY - s.y0;
    if (s.horiz === null && Math.hypot(mx, my) > 6) {
      s.horiz = Math.abs(mx) > Math.abs(my);
      if (s.horiz) {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.classList.add("dragging");
      }
    }
    if (!s.horiz) return;
    s.dx = mx;
    setX(Math.min(0, Math.max(OPEN_X - 30, (open ? OPEN_X : 0) + mx)));
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = g.current;
    if (!s.active) return;
    s.active = false;
    e.currentTarget.classList.remove("dragging");
    // the finger moved up or down: that was scrolling the list, not a tap
    if (s.horiz === false) return;
    if (s.horiz === null) {
      if (open) {
        setOpen(false);
        setX(0);
      } else onOpen();
      return;
    }
    const nowOpen = (open ? OPEN_X : 0) + s.dx < OPEN_X / 2;
    setOpen(nowOpen);
    setX(nowOpen ? OPEN_X : 0);
    if (nowOpen) haptic(8);
  };

  // the browser took the gesture over (the list started scrolling): put the row back, open nothing
  const onCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = g.current;
    if (!s.active) return;
    s.active = false;
    e.currentTarget.classList.remove("dragging");
    setX(open ? OPEN_X : 0);
  };

  const close = () => {
    setOpen(false);
    setX(0);
  };
  const toggleArchive = async () => {
    close();
    await updateDeck(deck.id, { archived: !deck.archived });
    toast(deck.archived ? `«${deck.name}» снова в списке` : `«${deck.name}» в архиве`, {
      label: "Отменить",
      run: () => updateDeck(deck.id, { archived: !!deck.archived }),
    });
  };
  const remove = async () => {
    close();
    await updateDeck(deck.id, { deleted: true });
    haptic(15);
    toast(`«${deck.name}» удалена`, { label: "Отменить", run: () => updateDeck(deck.id, { deleted: false }) });
  };

  return (
    <div className="row-wrap">
      <div className="row-actions" aria-hidden={!open}>
        <button className="edit" onClick={() => { close(); onEdit(); }} tabIndex={open ? 0 : -1}>Изменить</button>
        <button className="arch" onClick={toggleArchive} tabIndex={open ? 0 : -1}>{deck.archived ? "Вернуть" : "Архив"}</button>
        <button className="del" onClick={remove} tabIndex={open ? 0 : -1}>Удалить</button>
      </div>
      <div
        ref={rowRef}
        className="row"
        role="button"
        tabIndex={0}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
        onKeyDown={(e) => (e.key === "Enter" ? onOpen() : e.key === "Delete" ? remove() : undefined)}
      >
        <Ring p={stats.progress} />
        <span>
          <b>{deck.name}</b>
          <small className="num">{stats.total} {deck.kind === "subject" ? plural(stats.total, "карточка", "карточки", "карточек") : plural(stats.total, "слово", "слова", "слов")}</small>
        </span>
        <span className={`due num ${stats.due ? "" : "zero"}`} aria-label={`На сегодня: ${stats.due}`} title="Карточек на сегодня">{stats.due}</span>
        <button className="icon-btn row-more" onClick={(e) => { e.stopPropagation(); close(); onEdit(); }} aria-label={`Колода «${deck.name}»: изменить или удалить`} title="Изменить или удалить">
          <IconMore width={18} height={18} />
        </button>
      </div>
    </div>
  );
}
