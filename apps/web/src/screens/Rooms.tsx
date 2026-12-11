import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "../components/Sheet";
import { IconBack, IconSend } from "../components/Icons";
import { RoomDecks } from "./RoomDecks";

interface RoomItem { id: string; name: string; owner: string; ownerId: string; members: number; lastAt: number | null }
interface Member { id: string; login: string; joinedAt: number; owner: boolean }
interface RoomView { id: string; name: string; ownerId: string; member: boolean; manage: boolean; max: number; members: Member[]; code?: string; url?: string }
interface Stats { streak: number; learned: number; reviews7: number; correct7: number; points7: number; lastAt: number | null }
interface Row { id: string; login: string; me: boolean; hidden: boolean; stats: Stats | null }
interface Message { id: number; userId: string | null; login: string | null; text: string; at: number }

/** App.tsx puts a room id here (after following a room link); the list then opens it. */
export const OPEN_ROOM_KEY = "kaytadan-room";
export const OPEN_ROOM_EVENT = "kaytadan:room";

const failed = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Rooms: groups with an invite link, a chat and their own rating. */
export function Rooms({ onLogin, onStudy }: { onLogin: () => void; onStudy: (deckId: string) => void }) {
  const { server, user } = useAccount();
  const [openId, setOpenId] = useState<string | null>(() => sessionStorage.getItem(OPEN_ROOM_KEY));

  useEffect(() => {
    const on = () => setOpenId(sessionStorage.getItem(OPEN_ROOM_KEY));
    window.addEventListener(OPEN_ROOM_EVENT, on);
    return () => window.removeEventListener(OPEN_ROOM_EVENT, on);
  }, []);
  const open = (id: string | null) => {
    if (id) sessionStorage.setItem(OPEN_ROOM_KEY, id);
    else sessionStorage.removeItem(OPEN_ROOM_KEY);
    setOpenId(id);
  };

  if (server === "checking") return <p className="note">Проверяем сервер…</p>;
  if (server === "offline") return <p className="note">Комнаты работают через ваш сервер, а он сейчас недоступен. Учёба работает как обычно.</p>;
  if (!user)
    return (
      <div className="empty-state">
        <h3>Учитесь группой</h3>
        <p>Создайте комнату для класса, курса или друзей: общий чат и рейтинг недели. Для этого нужен аккаунт.</p>
        <button className="btn primary" onClick={onLogin}>Войти</button>
      </div>
    );
  return openId ? <Room id={openId} onBack={() => open(null)} onStudy={onStudy} /> : <RoomList onOpen={open} />;
}

function RoomList({ onOpen }: { onOpen: (id: string) => void }) {
  const { toast } = useUi();
  const [data, setData] = useState<{ rooms: RoomItem[]; all?: RoomItem[]; limits: { maxMembers: number; perUser: number } } | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<typeof data>("/api/rooms").then(setData, (e) => setError(failed(e, "Не удалось загрузить комнаты")));
  }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ id: string }>("/api/rooms", { body: { name: name.trim() } });
      toast("Комната создана. Пригласите участников ссылкой");
      onOpen(r.id);
    } catch (err) {
      toast(failed(err, "Не удалось создать комнату"));
      setBusy(false);
    }
  };

  const mineIds = new Set(data?.rooms.map((r) => r.id));
  const others = data?.all?.filter((r) => !mineIds.has(r.id)) ?? [];
  return (
    <div className="friends">
      <section className="block-sec">
        <div className="label">Новая комната</div>
        <form className="type-form" onSubmit={create}>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Например, IELTS 2026 или 9 «Б»" aria-label="Название комнаты" />
          <button className="btn" disabled={busy || !name.trim()}>Создать</button>
        </form>
        <small className="note">Вы станете админом комнаты и сможете позвать людей одной ссылкой.</small>
      </section>

      <section className="block-sec">
        <div className="label">Мои комнаты</div>
        {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
        {data && !data.rooms.length && <p className="note">Пока ни одной. Создайте комнату или попросите ссылку у того, кто уже создал.</p>}
        {!!data?.rooms.length && <RoomRows rooms={data.rooms} onOpen={onOpen} />}
      </section>

      {!!others.length && (
        <section className="block-sec">
          <div className="label">Все комнаты сервера</div>
          <RoomRows rooms={others} onOpen={onOpen} />
          <small className="note">Видно только вам как администратору сервера.</small>
        </section>
      )}
    </div>
  );
}

function RoomRows({ rooms, onOpen }: { rooms: RoomItem[]; onOpen: (id: string) => void }) {
  return (
    <div className="list">
      {rooms.map((r) => (
        <button className="item board-row room-row" key={r.id} onClick={() => onOpen(r.id)}>
          <span className="who">
            <b>{r.name}</b>
            <small>{r.members} {plural(r.members, "участник", "участника", "участников")} · админ {r.owner}</small>
          </span>
          <span className="chev" aria-hidden />
        </button>
      ))}
    </div>
  );
}

type Pane = "chat" | "decks" | "board" | "people";

function Room({ id, onBack, onStudy }: { id: string; onBack: () => void; onStudy: (deckId: string) => void }) {
  const { user } = useAccount();
  const { toast } = useUi();
  const [room, setRoom] = useState<RoomView | null>(null);
  const [error, setError] = useState("");
  const [pane, setPaneState] = useState<Pane>(() => (sessionStorage.getItem(`kaytadan-room-pane:${id}`) as Pane) || "chat");
  const setPane = (p: Pane) => {
    sessionStorage.setItem(`kaytadan-room-pane:${id}`, p);
    setPaneState(p);
    if (p === "decks" || p === "people") load(); // someone may have joined by the link meanwhile
  };
  const [settings, setSettings] = useState(false);

  const load = useCallback(async () => {
    try {
      setRoom(await api<RoomView>(`/api/rooms/${id}`));
      setError("");
    } catch (e) {
      setError(failed(e, "Не удалось открыть комнату"));
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  const share = async () => {
    if (!room?.url) return;
    const text = `Заходи в комнату «${room.name}» в Kaytadan — будем учить вместе`;
    try {
      if (navigator.share) return await navigator.share({ title: "Kaytadan", text, url: room.url });
    } catch {
      return;
    }
    try {
      await navigator.clipboard.writeText(room.url);
      toast("Ссылка скопирована");
    } catch {
      toast(room.url);
    }
  };

  return (
    <div className="room">
      <div className="room-head">
        <button className="icon-btn" onClick={onBack} aria-label="К списку комнат"><IconBack /></button>
        <div className="t">
          <b>{room?.name ?? "Комната"}</b>
          {room && <small>{room.members.length} из {room.max} · {room.manage ? (room.ownerId === user?.id ? "вы админ" : "вы управляете как админ сервера") : "участник"}</small>}
        </div>
        {room && <button className="link-btn" onClick={() => setSettings(true)}>{room.manage ? "Управление" : "О комнате"}</button>}
      </div>
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
      {room && (
        <>
          <div className="seg" role="group" aria-label="Раздел комнаты" style={{ ["--n" as string]: 4 }}>
            <button aria-pressed={pane === "chat"} onClick={() => setPane("chat")}>Чат</button>
            <button aria-pressed={pane === "decks"} onClick={() => setPane("decks")}>Темы</button>
            <button aria-pressed={pane === "board"} onClick={() => setPane("board")}>Рейтинг</button>
            <button aria-pressed={pane === "people"} onClick={() => setPane("people")}>Участники</button>
          </div>
          {pane === "chat" && <Chat room={room} />}
          {pane === "decks" && <RoomDecks room={room} onStudy={onStudy} />}
          {pane === "board" && <Board roomId={room.id} />}
          {pane === "people" && <People room={room} onShare={share} onChange={load} />}
          <RoomSettings room={room} open={settings} onClose={() => setSettings(false)} onShare={share} onChange={load} onGone={onBack} />
        </>
      )}
    </div>
  );
}

const time = (t: number) => {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** The chat asks the server for new messages every few seconds while it is on screen. */
function Chat({ room }: { room: RoomView }) {
  const { user } = useAccount();
  const { toast } = useUi();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<Message | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastId = useRef(0);
  const stick = useRef(true);

  const fetchNew = useCallback(async () => {
    try {
      const after = lastId.current;
      const r = await api<{ messages: Message[] }>(`/api/rooms/${room.id}/messages${after ? `?after=${after}` : ""}`);
      if (!r.messages.length && after) return;
      lastId.current = r.messages.at(-1)?.id ?? lastId.current;
      setMessages((old) => (after && old ? [...old, ...r.messages] : r.messages));
    } catch {
      /* offline for a moment: the next round tries again */
    }
  }, [room.id]);

  useEffect(() => {
    lastId.current = 0;
    fetchNew();
    const t = window.setInterval(() => document.visibilityState === "visible" && fetchNew(), 4000);
    return () => window.clearInterval(t);
  }, [fetchNew]);

  // keep the newest message in view unless the person scrolled up to read
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await api(`/api/rooms/${room.id}/messages`, { body: { text } });
      setText("");
      stick.current = true;
      await fetchNew();
    } catch (err) {
      toast(failed(err, "Сообщение не отправлено"));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (m: Message) => {
    setMenu(null);
    try {
      await api(`/api/rooms/${room.id}/messages/${m.id}/delete`, { body: {} });
      setMessages((old) => old?.filter((x) => x.id !== m.id) ?? null);
    } catch (err) {
      toast(failed(err, "Не удалось удалить"));
    }
  };

  return (
    <div className="chat">
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {messages && !messages.length && <p className="note chat-empty">Сообщений пока нет. Напишите первым — например, договоритесь, сколько слов учите за неделю.</p>}
        {messages?.map((m, i) => {
          const mine = m.userId === user?.id;
          const head = i === 0 || messages[i - 1].userId !== m.userId || m.at - messages[i - 1].at > 600_000;
          const canDelete = mine || room.manage;
          return (
            <div className={`msg ${mine ? "mine" : ""} ${head ? "head" : ""}`} key={m.id}>
              {head && (
                <div className="msg-meta">
                  {!mine && <b>{m.login ?? "удалённый аккаунт"}</b>}
                  <span>{time(m.at)}</span>
                </div>
              )}
              <button className="bubble" onClick={() => canDelete && setMenu(m)} disabled={!canDelete} aria-label={canDelete ? "Действия с сообщением" : undefined}>
                {m.text}
              </button>
            </div>
          );
        })}
      </div>
      {room.member ? (
        <form className="chat-form" onSubmit={send}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(e);
              }
            }}
            rows={1}
            maxLength={1000}
            placeholder="Сообщение"
            aria-label="Сообщение"
          />
          <button className="icon-btn send" disabled={busy || !text.trim()} aria-label="Отправить"><IconSend /></button>
        </form>
      ) : (
        <p className="note">Вы не участник этой комнаты, поэтому не можете писать. Читать и управлять можно как администратору сервера.</p>
      )}
      <Sheet open={!!menu} title="Сообщение" onClose={() => setMenu(null)}>
        {menu && (
          <>
            <p className="note" style={{ whiteSpace: "pre-wrap" }}>{menu.text}</p>
            <button className="btn danger" onClick={() => remove(menu)}>Удалить сообщение</button>
          </>
        )}
      </Sheet>
    </div>
  );
}

function Board({ roomId }: { roomId: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ rows: Row[] }>(`/api/rooms/${roomId}/board`).then((b) => setRows(b.rows), (e) => setError(failed(e, "Не удалось загрузить рейтинг")));
  }, [roomId]);
  return (
    <section className="block-sec">
      {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
      {rows && (
        <div className="list board">
          {rows.map((r, i) => (
            <div className={`item board-row ${r.me ? "me" : ""}`} key={r.id}>
              <span className="place num">{r.stats ? i + 1 : "—"}</span>
              <span className="who">
                <b>{r.login}{r.me && <small> · вы</small>}</b>
                <small>{r.stats ? `${r.stats.streak} ${plural(r.stats.streak, "день", "дня", "дней")} подряд · выучено ${r.stats.learned}` : "скрыл прогресс"}</small>
              </span>
              <span className="pts num">{r.stats ? r.stats.points7 : ""}<small>{r.stats ? " очк." : ""}</small></span>
            </div>
          ))}
        </div>
      )}
      <small className="note">За последние 7 дней. Очки: 1 за каждый ответ и ещё 1, если вспомнили.</small>
    </section>
  );
}

function People({ room, onShare, onChange }: { room: RoomView; onShare: () => void; onChange: () => void }) {
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const kick = async (m: Member) => {
    if (!confirm(`Удалить ${m.login} из комнаты?`)) return;
    setBusy(true);
    try {
      await api(`/api/rooms/${room.id}/kick`, { body: { id: m.id } });
      toast(`${m.login} удалён из комнаты`);
      onChange();
    } catch (e) {
      toast(failed(e, "Не получилось"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="block-sec">
      {room.manage && (
        <>
          <button className="btn primary" onClick={onShare}>Пригласить по ссылке</button>
          <small className="note">По ссылке можно сразу войти или создать аккаунт — отдельный код не нужен. Мест: {room.max - room.members.length} из {room.max}.</small>
        </>
      )}
      <div className="list">
        {room.members.map((m) => (
          <div className="item friend-req" key={m.id}>
            <span>{m.login}{m.owner && <small className="muted"> · админ</small>}</span>
            {room.manage && !m.owner && <button className="link-btn" disabled={busy} onClick={() => kick(m)}>Удалить</button>}
          </div>
        ))}
      </div>
    </section>
  );
}

function RoomSettings({ room, open, onClose, onShare, onChange, onGone }: {
  room: RoomView; open: boolean; onClose: () => void; onShare: () => void; onChange: () => void; onGone: () => void;
}) {
  const { toast } = useUi();
  const { user } = useAccount();
  const [name, setName] = useState(room.name);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(room.name), [room.name, open]);

  const run = async (path: string, body: object, done: string, after?: () => void) => {
    setBusy(true);
    try {
      await api(`/api/rooms/${room.id}/${path}`, { body });
      toast(done);
      if (after) after();
      else onChange();
    } catch (e) {
      toast(failed(e, "Не получилось"));
    } finally {
      setBusy(false);
    }
  };
  const gone = () => {
    onClose();
    onGone();
  };

  return (
    <Sheet open={open} title={room.manage ? "Управление комнатой" : "О комнате"} onClose={onClose}>
      <div style={{ display: "grid", gap: 14 }}>
        {room.manage && (
          <>
            <form
              className="field"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim() && name.trim() !== room.name) run("rename", { name: name.trim() }, "Название изменено");
              }}
            >
              <label htmlFor="room-name">Название</label>
              <div className="type-form">
                <input id="room-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
                <button className="btn" disabled={busy || !name.trim() || name.trim() === room.name}>Сохранить</button>
              </div>
            </form>
            <div className="field">
              <label>Ссылка-приглашение</label>
              <button className="btn" onClick={onShare}>Поделиться ссылкой</button>
              <button className="btn" disabled={busy} onClick={() => confirm("Старая ссылка перестанет работать. Продолжить?") && run("link", {}, "Создана новая ссылка, старая больше не работает")}>
                Сделать новую ссылку
              </button>
              <span className="note">Если ссылка попала не туда — сделайте новую. Тем, кто уже в комнате, ничего не нужно делать.</span>
            </div>
          </>
        )}
        {!room.manage && <p className="note">Админ комнаты: {room.members.find((m) => m.owner)?.login}. Участников: {room.members.length} из {room.max}.</p>}
        {room.member && (
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              confirm(
                room.ownerId !== user?.id
                  ? "Выйти из комнаты?"
                  : room.members.length > 1
                    ? "Выйти из комнаты? Админом станет участник, который дольше всех в комнате."
                    : "Вы последний участник: комната и чат будут удалены. Выйти?",
              ) && run("leave", {}, "Вы вышли из комнаты", gone)
            }
          >
            Выйти из комнаты
          </button>
        )}
        {room.manage && (
          <button className="btn danger" disabled={busy} onClick={() => confirm(`Удалить комнату «${room.name}» вместе с чатом? Это нельзя отменить.`) && run("delete", {}, "Комната удалена", gone)}>
            Удалить комнату
          </button>
        )}
      </div>
    </Sheet>
  );
}
