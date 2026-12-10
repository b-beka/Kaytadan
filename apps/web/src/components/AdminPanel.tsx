import { useEffect, useState } from "react";
import type { Stages } from "@kaytadan/core";
import { api, ApiError } from "../lib/api";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "./Sheet";

interface Stats { streak: number; learned: number; reviews7: number; correct7: number; points7: number; lastAt: number | null }
interface PersonRow {
  id: string; login: string; isAdmin: boolean; createdAt: number; lastSeen: number | null; devices: number;
  hidden: boolean; topics: number; cards: number; stats: Stats;
}
interface PersonDetail extends PersonRow {
  stages: Stages; reviews: number; activeDays: number; memory: { answers: number; percent: number | null };
  days: { day: string; n: number }[];
  topicList: { id: string; name: string; archived: boolean; cards: number; learned: number }[];
  materials: number; friends: number; rooms: string[];
}
interface Invite { code: string; createdAt: number; expiresAt: number; usedAt: number | null; usedBy: string | null }

const DAY = 86_400_000;
const STAGES: [keyof Omit<Stages, "total">, string][] = [["strong", "Знает хорошо"], ["young", "Закрепляет"], ["learning", "Учит сейчас"], ["fresh", "Новые"]];
const dateOf = (t: number) =>
  new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "short", ...(new Date(t).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
/** "сегодня", "вчера", "5 дек" */
function when(t: number | null): string {
  if (!t) return "ещё не было";
  const start = new Date().setHours(0, 0, 0, 0);
  return t >= start ? "сегодня" : t >= start - DAY ? "вчера" : dateOf(t);
}
const seen = (t: number | null) => (t && Date.now() - t < 3 * 60_000 ? "сейчас в сети" : t ? `вход ${when(t)}` : "ещё не входил");

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Invitations, members and their progress on the user's own server; only its administrator sees this. */
export function AdminPanel({ meId }: { meId: string }) {
  const { toast } = useUi();
  const [people, setPeople] = useState<PersonRow[] | null>(null);
  const [error, setError] = useState("");
  const [invites, setInvites] = useState<Invite[]>([]);
  const [link, setLink] = useState<{ label: string; url: string } | null>(null);
  const [open, setOpen] = useState<PersonRow | null>(null);

  const load = () => {
    api<{ people: PersonRow[] }>("/api/admin/people").then(
      (r) => { setPeople(r.people); setError(""); },
      (e) => setError(e instanceof ApiError ? e.message : "Не удалось загрузить участников"),
    );
    api<{ invites: Invite[] }>("/api/admin/invites").then((r) => setInvites(r.invites), (e) => toast((e as Error).message));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  const newInvite = async () => {
    try {
      const r = await api<{ code: string; url: string }>("/api/admin/invites", { body: {} });
      setLink({ label: `Приглашение ${r.code} · действует 7 дней`, url: r.url });
      toast((await copy(r.url)) ? "Ссылка скопирована" : "Скопируйте ссылку из поля ниже");
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const revoke = async (code: string) => {
    try {
      await api(`/api/admin/invites/${encodeURIComponent(code)}`, { method: "DELETE" });
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const active = invites.filter((i) => !i.usedAt && i.expiresAt > Date.now());
  const studied = (n: number) => people?.filter((p) => p.stats.lastAt && p.stats.lastAt >= new Date().setHours(0, 0, 0, 0) - n * DAY).length ?? 0;

  return (
    <div className="stats">
      {error && <p className="note" role="alert" style={{ color: "var(--again)", marginBottom: 14 }}>{error}</p>}
      {people && (
        <>
          <div className="tiles">
            <div className="tile-stat">
              <b className="num">{people.length}</b>
              <span>{plural(people.length, "участник", "участника", "участников")}</span>
              <small>Новых за 30 дней: {people.filter((p) => p.createdAt > Date.now() - 30 * DAY).length}</small>
            </div>
            <div className="tile-stat">
              <b className="num">{studied(0)}</b>
              <span>активных сегодня</span>
              <small>За 7 дней: {studied(6)}</small>
            </div>
          </div>
          <div className="label group-title">Участники</div>
          <div className="list">
            {people.map((p) => (
              <button className="item plan-row" key={p.id} onClick={() => setOpen(p)}>
                <span>
                  <b>{p.login}{p.id === meId && <small className="inline"> · вы</small>}</b>
                  <small>{seen(p.lastSeen)} · выучено {p.stats.learned} из {p.cards}</small>
                </span>
                <span className="chev" aria-hidden="true" />
              </button>
            ))}
          </div>
        </>
      )}

      <div className="label group-title">Приглашения</div>
      <div className="set">
        <div className="set-row">
          <span><b>Пригласить человека</b><small>Ссылка с кодом, один раз, 7 дней</small></span>
          <button className="link" onClick={newInvite}>Создать</button>
        </div>
        {link && (
          <div className="set-row" style={{ display: "grid", gap: 6 }}>
            <small>{link.label}</small>
            <input className="copy-field" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} aria-label="Ссылка" />
          </div>
        )}
        {active.map((i) => (
          <div className="set-row" key={i.code}>
            <span><b className="mono">{i.code}</b><small>до {dateOf(i.expiresAt)}</small></span>
            <button className="link danger" onClick={() => revoke(i.code)}>Отозвать</button>
          </div>
        ))}
      </div>

      <Sheet open={!!open} title={open?.login ?? ""} onClose={() => setOpen(null)}>
        {open && <Person key={open.id} row={open} me={open.id === meId} onGone={() => { setOpen(null); load(); }} />}
      </Sheet>
    </div>
  );
}

function Person({ row, me, onGone }: { row: PersonRow; me: boolean; onGone: () => void }) {
  const { toast } = useUi();
  const [p, setP] = useState<PersonDetail | null>(null);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  useEffect(() => {
    api<PersonDetail>(`/api/admin/people/${row.id}`).then(setP, (e) => setError(e instanceof ApiError ? e.message : "Не удалось загрузить"));
  }, [row.id]);

  const resetLink = async () => {
    try {
      const { url } = await api<{ url: string }>(`/api/admin/users/${row.id}/reset-link`, { body: {} });
      setLink(url);
      toast((await copy(url)) ? "Ссылка скопирована" : "Скопируйте ссылку из поля");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async () => {
    if (!confirm(`Удалить аккаунт ${row.login}? Его данные на сервере будут удалены, вернуть их нельзя.`)) return;
    try {
      await api(`/api/admin/users/${row.id}`, { method: "DELETE" });
      toast(`Аккаунт ${row.login} удалён`);
      onGone();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (error) return <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>;
  if (!p) return <p className="note">Загружаем…</p>;
  const max = Math.max(1, ...p.days.map((d) => d.n));
  const facts: [string, string][] = [
    ["Роль", p.isAdmin ? "главный админ" : "участник"],
    ["Аккаунт создан", dateOf(p.createdAt)],
    ["Последний вход", p.lastSeen ? (Date.now() - p.lastSeen < 3 * 60_000 ? "сейчас в сети" : when(p.lastSeen)) : "ещё не было"],
    ["Последнее занятие", when(p.stats.lastAt)],
    ["Вошли с устройств", String(p.devices)],
    ["Друзья", String(p.friends)],
    ["Комнаты", p.rooms.length ? p.rooms.join(", ") : "нет"],
    ["Лекции и тексты", String(p.materials)],
  ];
  return (
    <div className="stats">
      <div className="tiles">
        <div className="tile-stat"><b className="num">{p.stats.streak}</b><span>{plural(p.stats.streak, "день", "дня", "дней")} подряд</span><small>Всего дней: {p.activeDays}</small></div>
        <div className="tile-stat"><b className="num">{p.stats.reviews7}</b><span>{plural(p.stats.reviews7, "ответ", "ответа", "ответов")} за 7 дней</span><small>За всё время: {p.reviews}</small></div>
        <div className="tile-stat"><b className="num">{p.stats.learned}</b><span>выучено карточек</span><small>Всего: {p.cards}</small></div>
        <div className="tile-stat"><b className="num">{p.memory.percent === null ? "—" : `${p.memory.percent}%`}</b><span>вспоминает</span><small>{p.memory.percent === null ? "Мало повторений" : "За 30 дней"}</small></div>
      </div>

      <section className="block">
        <h3>Ответы <small>14 дней</small></h3>
        {p.days.some((d) => d.n) ? (
          <div className="fc fc14">
            {p.days.map((d, i) => (
              <div key={d.day} className={i === p.days.length - 1 ? "now" : undefined}>
                <em className="num">{d.n || ""}</em>
                <span style={{ height: `${(d.n / max) * 56}px` }} />
                <small className="num">{Number(d.day.slice(8))}</small>
              </div>
            ))}
          </div>
        ) : <p className="note">За две недели занятий не было.</p>}
      </section>

      <section className="block">
        <h3>Карточки <small className="num">всего {p.stages.total}</small></h3>
        {p.stages.total > 0 && (
          <div className="stage-bar" aria-hidden="true">
            {STAGES.map(([k]) => p.stages[k] > 0 && <i key={k} data-s={k} style={{ flexGrow: p.stages[k] }} />)}
          </div>
        )}
        <ul className="stages">
          {STAGES.map(([k, title]) => (
            <li key={k}><i data-s={k} aria-hidden="true" /><span>{title}</span><b className="num">{p.stages[k]}</b></li>
          ))}
        </ul>
      </section>

      {p.topicList.length > 0 && (
        <section className="block">
          <h3>Темы <small className="num">{p.topicList.length}</small></h3>
          <dl className="facts">
            {p.topicList.map((t) => (
              <div key={t.id}><dt>{t.name}{t.archived && " · в архиве"}</dt><dd className="num">{t.learned} из {t.cards}</dd></div>
            ))}
          </dl>
          <p className="note">Сколько карточек выучено. Сами карточки и лекции здесь не показываются.</p>
        </section>
      )}

      <section className="block">
        <h3>Аккаунт</h3>
        <dl className="facts">
          {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
        {p.hidden && <p className="note">Прогресс скрыт от друзей. Вы видите его как администратор.</p>}
      </section>

      <div className="set" style={{ marginBottom: 0 }}>
        <div className="set-row">
          <span><b>Сброс пароля</b><small>Ссылка на 12 часов, один раз. Отправьте её только этому человеку</small></span>
          <button className="link" onClick={resetLink}>Создать</button>
        </div>
        {link && <div className="set-row"><input className="copy-field" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Ссылка для сброса пароля" /></div>}
        {!me && (
          <div className="set-row">
            <span><b>Удалить аккаунт</b><small>Вместе со всеми данными на сервере</small></span>
            <button className="link danger" onClick={remove}>Удалить</button>
          </div>
        )}
      </div>
    </div>
  );
}
