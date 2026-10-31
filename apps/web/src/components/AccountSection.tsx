import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { useSync } from "../lib/sync";
import type { AuthMode } from "./AuthSheet";

const fmtDate = (t: number | null) => (t ? new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) : "—");

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function AccountSection({ onAuth }: { onAuth: (mode: AuthMode) => void }) {
  const { server, user, refresh, setUser } = useAccount();
  const { toast } = useUi();

  const logout = async () => {
    try {
      await api("/api/auth/logout", { body: {} });
    } catch {
      /* the cookie is cleared by the server; if it's unreachable, forget the user locally */
    }
    setUser(null);
    toast("Вы вышли из аккаунта");
  };

  return (
    <>
      <span className="label group-title">Аккаунт</span>
      <div className="set">
        {server === "checking" && <div className="set-row"><span className="muted">Проверяем сервер…</span></div>}
        {server === "offline" && (
          <div className="set-row">
            <span><b>Сервер недоступен</b><small>Приложение работает и без него, данные хранятся на устройстве</small></span>
            <button className="link" onClick={refresh}>Проверить</button>
          </div>
        )}
        {server === "online" && !user && (
          <>
            <div className="set-row">
              <span><b>Аккаунт на своём сервере</b><small>Колоды и прогресс будут одинаковыми на телефоне и компьютере</small></span>
            </div>
            <div className="set-row">
              <button className="btn primary" style={{ flex: 1, minHeight: 42 }} onClick={() => onAuth("login")}>Войти</button>
              <button className="btn" style={{ flex: 1, minHeight: 42 }} onClick={() => onAuth("register")}>Создать аккаунт</button>
            </div>
          </>
        )}
        {server === "online" && user && (
          <>
            <div className="set-row">
              <span>
                <b>{user.login}</b>
                <small>{user.isAdmin ? "Администратор сервера" : "Участник"}</small>
              </span>
            </div>
            <SyncRow />
            <div className="set-row">
              <span><b>Пароль</b></span>
              <button className="link" onClick={() => onAuth("password")}>Сменить</button>
            </div>
            <div className="set-row">
              <span><b>Выйти из аккаунта</b><small>Колоды на устройстве останутся, синхронизация остановится</small></span>
              <button className="link danger" onClick={logout}>Выйти</button>
            </div>
          </>
        )}
      </div>
      {server === "online" && user?.isAdmin && <AdminPanel meId={user.id} />}
    </>
  );
}

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return "только что";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч назад`;
  return new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
}

function SyncRow() {
  const { state, error, lastAt, pending, rejected, syncNow } = useSync();
  const text =
    state === "syncing" ? "Синхронизация…"
    : state === "error" || state === "blocked" ? error
    : pending > 0 ? `Не отправлено: ${pending} ${plural(pending, "изменение", "изменения", "изменений")}`
    : rejected > 0 ? `Сервер не принял ${rejected} ${plural(rejected, "запись", "записи", "записей")} — слишком большие или повреждённые`
    : lastAt ? `Всё синхронизировано · ${ago(lastAt)}`
    : "Ещё не синхронизировано";
  return (
    <div className="set-row">
      <span>
        <b>Синхронизация</b>
        <small className={state === "error" || state === "blocked" ? "sync-err" : ""} aria-live="polite">{text}</small>
      </span>
      <button className="link" onClick={syncNow} disabled={state === "syncing"}>Обновить</button>
    </div>
  );
}

interface AdminUser { id: string; login: string; isAdmin: boolean; createdAt: number; lastSeen: number | null }
interface Invite { code: string; createdAt: number; expiresAt: number; usedAt: number | null; usedBy: string | null }

function AdminPanel({ meId }: { meId: string }) {
  const { toast } = useUi();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [link, setLink] = useState<{ label: string; url: string } | null>(null);

  const load = async () => {
    try {
      const [u, i] = await Promise.all([
        api<{ users: AdminUser[] }>("/api/admin/users"),
        api<{ invites: Invite[] }>("/api/admin/invites"),
      ]);
      setUsers(u.users);
      setInvites(i.invites);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const share = async (label: string, url: string) => {
    setLink({ label, url });
    toast((await copy(url)) ? "Ссылка скопирована" : "Скопируйте ссылку из поля ниже");
  };
  const newInvite = async () => {
    try {
      const r = await api<{ code: string; url: string }>("/api/admin/invites", { body: {} });
      await share(`Приглашение ${r.code} · действует 7 дней`, r.url);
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
  const resetLink = async (u: AdminUser) => {
    try {
      const r = await api<{ url: string }>(`/api/admin/users/${u.id}/reset-link`, { body: {} });
      await share(`Сброс пароля для ${u.login} · действует 24 часа, один раз`, r.url);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (u: AdminUser) => {
    if (!confirm(`Удалить аккаунт ${u.login}? Его данные на сервере будут удалены.`)) return;
    try {
      await api(`/api/admin/users/${u.id}`, { method: "DELETE" });
      toast(`Аккаунт ${u.login} удалён`);
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const active = invites.filter((i) => !i.usedAt && i.expiresAt > Date.now());

  return (
    <>
      <span className="label group-title">Сервер</span>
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
            <span><b className="mono">{i.code}</b><small>до {fmtDate(i.expiresAt)}</small></span>
            <button className="link danger" onClick={() => revoke(i.code)}>Отозвать</button>
          </div>
        ))}
      </div>
      <span className="label group-title">Участники · {users.length}</span>
      <div className="set">
        {users.map((u) => (
          <div className="set-row" key={u.id}>
            <span>
              <b>{u.login}</b>
              <small>{u.isAdmin ? "администратор · " : ""}был {fmtDate(u.lastSeen)}</small>
            </span>
            <span style={{ display: "flex", gap: 14 }}>
              <button className="link" onClick={() => resetLink(u)}>Сброс пароля</button>
              {u.id !== meId && <button className="link danger" onClick={() => remove(u)}>Удалить</button>}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
