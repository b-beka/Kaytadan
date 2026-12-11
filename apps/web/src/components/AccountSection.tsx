import { api } from "../lib/api";
import { useAccount } from "../lib/account";
import { plural, useUi } from "../lib/ui";
import { useSync } from "../lib/sync";
import type { AuthMode } from "./AuthSheet";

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
              <span><b>Аккаунт на своём сервере</b><small>Темы и прогресс будут одинаковыми на телефоне и компьютере</small></span>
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
                <small>{user.isAdmin ? "Администратор сервера" : "Участник. Администратор сервера видит ваш прогресс и названия тем, но не сами карточки"}</small>
              </span>
            </div>
            <SyncRow />
            <div className="set-row">
              <span><b>Пароль</b></span>
              <button className="link" onClick={() => onAuth("password")}>Сменить</button>
            </div>
            <div className="set-row">
              <span><b>Выйти из аккаунта</b><small>Темы на устройстве останутся, синхронизация остановится</small></span>
              <button className="link danger" onClick={logout}>Выйти</button>
            </div>
          </>
        )}
      </div>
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

export function SyncRow() {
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
