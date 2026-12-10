import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "../components/Sheet";

interface Stats { streak: number; learned: number; reviews7: number; correct7: number; points7: number; lastAt: number | null }
interface Person { id: string; login: string }
interface Row extends Person { me: boolean; hidden: boolean; stats: Stats | null }
interface FriendsInfo { code: string; url: string; hidden: boolean; friends: Person[]; incoming: Person[]; outgoing: Person[] }

const ago = (t: number | null) => {
  if (!t) return "ещё не занимался";
  const d = Math.floor((Date.now() - t) / 86_400_000);
  return d <= 0 ? "занимался сегодня" : d === 1 ? "занимался вчера" : `занимался ${d} ${plural(d, "день", "дня", "дней")} назад`;
};

/** Friends, requests and the 7-day rating. Works through the user's server; studying never depends on it. */
export function Friends({ onLogin }: { onLogin: () => void }) {
  const { server, user } = useAccount();
  const { toast } = useUi();
  const [info, setInfo] = useState<FriendsInfo | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Row | null>(null);

  const load = useCallback(async () => {
    try {
      const [i, b] = await Promise.all([api<FriendsInfo>("/api/friends"), api<{ rows: Row[] }>("/api/friends/board")]);
      setInfo(i);
      setRows(b.rows);
      setError("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Не удалось загрузить друзей");
    }
  }, []);

  useEffect(() => {
    if (!user || server !== "online") return;
    // the streak is counted by the user's own calendar day
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    api("/api/friends/profile", { body: { tz } }).catch(() => {});
    load();
  }, [user, server, load]);

  if (server === "checking") return <p className="note">Проверяем сервер…</p>;
  if (server === "offline") return <p className="note">Друзья работают через ваш сервер, а он сейчас недоступен. Учёба и ваш прогресс работают как обычно.</p>;
  if (!user)
    return (
      <div className="empty-state">
        <h3>Учитесь вместе с друзьями</h3>
        <p>Добавляйте друзей, смотрите их прогресс и соревнуйтесь в рейтинге недели. Для этого нужен аккаунт.</p>
        <button className="btn primary" onClick={onLogin}>Войти</button>
      </div>
    );

  const act = async (path: string, body: object, done?: string) => {
    setBusy(true);
    try {
      await api(path, { body });
      if (done) toast(done);
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Не получилось, попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!login.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ result: "sent" | "friends"; person: Person }>("/api/friends/request", { body: { login: login.trim() } });
      toast(r.result === "friends" ? `Вы теперь друзья с ${r.person.login}` : `Заявка отправлена: ${r.person.login}`);
      setLogin("");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Не получилось, попробуйте ещё раз");
    } finally {
      setBusy(false);
    }
  };
  const share = async () => {
    if (!info) return;
    const text = "Добавь меня в друзья в Kaytadan — будем учить слова вместе";
    try {
      if (navigator.share) return await navigator.share({ title: "Kaytadan", text, url: info.url });
    } catch {
      return; // the user closed the share menu
    }
    try {
      await navigator.clipboard.writeText(info.url);
      toast("Ссылка скопирована");
    } catch {
      toast(info.url);
    }
  };

  return (
    <div className="friends">
      <section className="block-sec">
        <div className="label">Добавить друга</div>
        <form className="type-form" onSubmit={add}>
          <input value={login} onChange={(e) => setLogin(e.target.value)} placeholder="Логин друга" aria-label="Логин друга" autoCapitalize="off" autoComplete="off" spellCheck={false} />
          <button className="btn" disabled={busy || !login.trim()}>Добавить</button>
        </form>
        <button className="btn" onClick={share} disabled={!info}>Поделиться ссылкой на себя</button>
        <small className="note">По ссылке друг сразу отправит вам заявку. Вы — {user.login}.</small>
      </section>

      {!!info?.incoming.length && (
        <section className="block-sec">
          <div className="label">Заявки в друзья</div>
          <div className="list">
            {info.incoming.map((p) => (
              <div className="item friend-req" key={p.id}>
                <b>{p.login}</b>
                <span className="r">
                  <button className="link-btn" disabled={busy} onClick={() => act("/api/friends/decline", { id: p.id })}>Отклонить</button>
                  <button className="link-btn primary-link" disabled={busy} onClick={() => act("/api/friends/accept", { id: p.id }, `Вы теперь друзья с ${p.login}`)}>Принять</button>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="block-sec">
        <div className="label">Рейтинг за 7 дней</div>
        {error && <p className="note" role="alert" style={{ color: "var(--again)" }}>{error}</p>}
        {rows && (
          <div className="list board">
            {rows.map((r, i) => (
              <button className={`item board-row ${r.me ? "me" : ""}`} key={r.id} onClick={() => setOpen(r)}>
                <span className="place num">{r.stats ? i + 1 : "—"}</span>
                <span className="who">
                  <b>{r.login}{r.me && <small> · вы</small>}</b>
                  <small>{r.stats ? `${r.stats.streak} ${plural(r.stats.streak, "день", "дня", "дней")} подряд · выучено ${r.stats.learned}` : "скрыл прогресс"}</small>
                </span>
                <span className="pts num">{r.stats ? r.stats.points7 : ""}<small>{r.stats ? " очк." : ""}</small></span>
              </button>
            ))}
          </div>
        )}
        {rows && rows.length === 1 && <p className="note">Пока здесь только вы. Добавьте друзей, чтобы соревноваться.</p>}
        <small className="note">Очки: 1 за каждый ответ и ещё 1, если вспомнили.</small>
      </section>

      {!!info?.outgoing.length && (
        <section className="block-sec">
          <div className="label">Ждут ответа</div>
          <div className="list">
            {info.outgoing.map((p) => (
              <div className="item friend-req" key={p.id}>
                <span>{p.login}</span>
                <button className="link-btn" disabled={busy} onClick={() => act("/api/friends/cancel", { id: p.id })}>Отменить</button>
              </div>
            ))}
          </div>
        </section>
      )}

      {info && (
        <label className="check-row">
          <input type="checkbox" checked={info.hidden} disabled={busy} onChange={(e) => act("/api/friends/profile", { hidden: e.target.checked }, e.target.checked ? "Ваш прогресс скрыт от друзей" : "Друзья снова видят ваш прогресс")} />
          <span>Скрывать мой прогресс от друзей<small>Администратор сервера его всё равно видит</small></span>
        </label>
      )}

      <Sheet open={!!open} title={open?.me ? "Мой прогресс" : (open?.login ?? "")} onClose={() => setOpen(null)}>
        {open && (
          <>
            {open.stats ? (
              <div className="tiles" style={{ marginBottom: 0 }}>
                <div className="tile-stat"><b className="num">{open.stats.streak}</b><span>{plural(open.stats.streak, "день", "дня", "дней")} подряд</span></div>
                <div className="tile-stat"><b className="num">{open.stats.learned}</b><span>выучено слов</span></div>
                <div className="tile-stat"><b className="num">{open.stats.reviews7}</b><span>ответов за 7 дней</span></div>
                <div className="tile-stat"><b className="num">{open.stats.reviews7 ? `${Math.round((open.stats.correct7 / open.stats.reviews7) * 100)}%` : "—"}</b><span>вспомнил за 7 дней</span></div>
              </div>
            ) : (
              <p className="note">{open.login} скрыл свой прогресс.</p>
            )}
            {open.stats && <p className="note">{ago(open.stats.lastAt)}</p>}
            {!open.me && (
              <button
                className="btn danger"
                disabled={busy}
                onClick={async () => {
                  await act("/api/friends/remove", { id: open.id }, `${open.login} удалён из друзей`);
                  setOpen(null);
                }}
              >
                Удалить из друзей
              </button>
            )}
          </>
        )}
      </Sheet>
    </div>
  );
}
