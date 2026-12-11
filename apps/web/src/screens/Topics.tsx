import { useRef, useState } from "react";
import type { Deck } from "@kaytadan/core";
import { updateDeck } from "../lib/db";
import { grouped, groupScope } from "../lib/groups";
import { sumLoad, usePlan, type Plan } from "../lib/plan";
import { plural, useUi } from "../lib/ui";
import { useEnrich } from "../lib/enrich";
import { IconChevronDown, IconMore, IconPlus, IconSearch } from "../components/Icons";

interface Props {
  onOpen: (deck: Deck) => void;
  onStudy: (scope: string) => void;
  onNewDeck: () => void;
  /** make a folder, or change the one with this name */
  onGroup: (name?: string) => void;
  onEditDeck: (deck: Deck) => void;
  onAdd: () => void;
  onEnrich: () => void;
}

/** All topics; tapping one opens its page. */
export function Topics({ onOpen, onStudy, onNewDeck, onGroup, onEditDeck, onAdd, onEnrich }: Props) {
  const plan = usePlan();
  const enrich = useEnrich();
  const enrichText = [
    enrich.working ? `ищем «${enrich.working}»` : enrich.waiting ? `${enrich.waiting} в очереди` : "",
    enrich.open.length ? `${enrich.open.length} ${plural(enrich.open.length, "исправление", "исправления", "исправлений")} на проверку` : "",
  ].filter(Boolean).join(" · ");
  const [q, setQ] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const [openGroups, setOpenGroups] = useState<string[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "[]");
    } catch {
      return [];
    }
  });
  const toggleGroup = (name: string) =>
    setOpenGroups((old) => {
      const next = old.includes(name) ? old.filter((x) => x !== name) : [...old, name];
      sessionStorage.setItem(OPEN_KEY, JSON.stringify(next));
      return next;
    });

  const live = plan?.topics ?? [];
  const match = (d: Deck) => d.name.toLowerCase().includes(q.trim().toLowerCase());
  const active = live.filter((t) => !t.deck.archived && match(t.deck));
  const row = ({ deck: d, load }: Plan["topics"][number], sub = false) => (
    <DeckRow key={d.id} sub={sub} deck={d} stats={{ total: load.total, due: load.due, progress: load.total ? load.known / load.total : 0 }} onOpen={() => onOpen(d)} onEdit={() => onEditDeck(d)} />
  );
  const archived = live.filter((t) => t.deck.archived && match(t.deck));

  return (
    <>
      <div className="scr-head">
        <h2>Темы</h2>
        <button className="link-btn add" onClick={onNewDeck}><IconPlus width={14} height={14} />Новая тема</button>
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
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск темы" aria-label="Поиск темы" />
      </label>

      {plan && !live.length ? (
        <div className="empty-state" style={{ height: "auto", paddingTop: 40 }}>
          <h3>Тем пока нет</h3>
          <p>Тема — это предмет или раздел: «Биология», «Английский B2». Добавьте материал, и тема создастся сама.</p>
          <button className="btn primary" onClick={onAdd}>Добавить материал</button>
          <button className="btn" onClick={onNewDeck}>Создать пустую тему</button>
        </div>
      ) : (
        <>
          <div className="list">
            {/* while searching every topic is in plain sight, without folders */}
            {q.trim()
              ? active.map((t) => row(t))
              : grouped(active).map(({ name, items }) => {
                  if (!name) return row(items[0]);
                  const open = openGroups.includes(name);
                  const { due } = sumLoad(items);
                  return [
                    <div
                      key={`g:${name}`}
                      className="row folder"
                      role="button"
                      tabIndex={0}
                      aria-expanded={open}
                      onClick={() => toggleGroup(name)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                        e.preventDefault();
                        toggleGroup(name);
                      }}
                    >
                      <span className="fold" aria-hidden="true"><IconChevronDown /></span>
                      <span>
                        <b>{name}</b>
                        <small className="num">Папка · {items.length} {plural(items.length, "тема", "темы", "тем")}</small>
                      </span>
                      <span className={`due num ${due ? "" : "zero"}`} aria-label={`На сегодня: ${due}`} title="Карточек на сегодня">{due}</span>
                      <button className="icon-btn row-more" onClick={(e) => { e.stopPropagation(); onGroup(name); }} aria-label={`Папка «${name}»: изменить`} title="Изменить папку">
                        <IconMore width={18} height={18} />
                      </button>
                    </div>,
                    ...(open
                      ? [
                          due > 0 && <button key={`go:${name}`} className="folder-go" onClick={() => onStudy(groupScope(name))}>Учить все вместе<span className="chev" aria-hidden="true" /></button>,
                          ...items.map((t) => row(t, true)),
                        ]
                      : []),
                  ];
                })}
            {!active.length && q && <p className="muted" style={{ textAlign: "center", padding: "24px 0" }}>Ничего не нашлось</p>}
          </div>
          {active.length > 1 && <button className="btn" style={{ marginTop: 12 }} onClick={() => onGroup()}>Собрать темы в папку</button>}
          {active.length > 0 && <p className="hint-line">Число справа — карточек на сегодня. Изменить или удалить тему: ⋯ или смахнуть влево</p>}
          {archived.length > 0 && (
            <>
              <button className="section-toggle" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
                {showArchived ? "▾" : "▸"} Архив · {archived.length}
              </button>
              {showArchived && (
                <div className="list">
                  {archived.map((t) => row(t))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

const OPEN_KEY = "kaytadan-folders";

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

function DeckRow({ deck, sub, stats, onOpen, onEdit }: {
  deck: Deck; /** inside an open folder */ sub: boolean; stats: { total: number; due: number; progress: number }; onOpen: () => void; onEdit: () => void;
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
    <div className={`row-wrap ${sub ? "sub" : ""}`}>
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
        <button className="icon-btn row-more" onClick={(e) => { e.stopPropagation(); close(); onEdit(); }} aria-label={`Тема «${deck.name}»: изменить или удалить`} title="Изменить или удалить">
          <IconMore width={18} height={18} />
        </button>
      </div>
    </div>
  );
}
