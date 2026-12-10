import { useEffect, useState } from "react";
import { api, type User } from "../lib/api";
import { useAccount } from "../lib/account";
import { useUi } from "../lib/ui";
import { Sheet } from "./Sheet";

export type AuthMode = "login" | "register" | "reset" | "password";
export interface AuthRequest {
  mode: AuthMode;
  invite?: string;
  token?: string;
  /** code from a room link: it replaces the invite code and joins the room */
  room?: string;
}

const TITLES: Record<AuthMode, string> = {
  login: "Вход",
  register: "Новый аккаунт",
  reset: "Новый пароль",
  password: "Смена пароля",
};

export function AuthSheet({ request, onClose }: { request: AuthRequest | null; onClose: () => void }) {
  return (
    <Sheet open={!!request} title={request ? TITLES[request.mode] : ""} onClose={onClose}>
      {request && <AuthForm key={request.mode} request={request} onClose={onClose} />}
    </Sheet>
  );
}

function AuthForm({ request, onClose }: { request: AuthRequest; onClose: () => void }) {
  const { toast } = useUi();
  const { registration, setUser, refresh } = useAccount();
  const [mode, setMode] = useState(request.mode);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [current, setCurrent] = useState("");
  const [invite, setInvite] = useState(request.invite ?? "");
  const [setup, setSetup] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [roomInfo, setRoomInfo] = useState<{ name: string; full: boolean } | null>(null);
  useEffect(() => {
    if (!request.room) return;
    api<{ name: string; full: boolean }>(`/api/rooms/preview?code=${encodeURIComponent(request.room)}`).then(setRoomInfo, () => setRoomInfo(null));
  }, [request.room]);
  const byRoom = !!request.room && !!roomInfo && !roomInfo.full;
  const needsInvite = mode === "register" && registration === "invite" && !byRoom;
  const first = mode === "register" && registration === "first";
  const newPassword = mode === "register" || mode === "reset" || mode === "password";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (newPassword && password.length < 8) return setError("Пароль — не короче 8 символов");
    if (mode === "register" && !/^[A-Za-z0-9_.-]{3,32}$/.test(login)) {
      return setError("Логин: 3–32 символа, латинские буквы, цифры, точка, дефис или _");
    }
    setBusy(true);
    try {
      if (mode === "login" || mode === "register") {
        const res = await api<{ user: User }>(`/api/auth/${mode}`, {
          body: mode === "login" ? { login, password } : { login, password, ...(invite.trim() ? { invite: invite.trim() } : {}), ...(first ? { setup: setup.trim() } : {}), ...(byRoom ? { room: request.room } : {}) },
        });
        setUser(res.user);
        toast(mode === "login" ? `Вы вошли как ${res.user.login}` : `Аккаунт ${res.user.login} создан`);
      } else if (mode === "reset") {
        const res = await api<{ user: User }>("/api/auth/reset", { body: { token: request.token, password } });
        setUser(res.user);
        toast("Пароль изменён, вы вошли в аккаунт");
      } else {
        await api("/api/auth/password", { body: { current, next: password } });
        toast("Пароль изменён. На других устройствах нужно войти заново");
      }
      await refresh();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form style={{ display: "grid", gap: 14 }} onSubmit={submit} noValidate>
      {(mode === "login" || mode === "register") && (
        <div className="seg" style={{ "--n": 2 } as React.CSSProperties} role="group" aria-label="Режим">
          <button type="button" aria-pressed={mode === "login"} onClick={() => { setMode("login"); setError(""); }}>Вход</button>
          <button type="button" aria-pressed={mode === "register"} onClick={() => { setMode("register"); setError(""); }}>Регистрация</button>
        </div>
      )}
      {request.room && roomInfo && (mode === "login" || mode === "register") && (
        <p className="note">
          {roomInfo.full
            ? `Комната «${roomInfo.name}» заполнена — попросите админа освободить место.`
            : mode === "register"
              ? `После регистрации вы попадёте в комнату «${roomInfo.name}». Код приглашения не нужен.`
              : `После входа вы попадёте в комнату «${roomInfo.name}».`}
        </p>
      )}
      {first && <p className="note">Это первый аккаунт на сервере — он станет администратором и сможет приглашать других.</p>}
      {mode === "register" && !first && <p className="note">Администратор сервера видит ваш прогресс и названия тем, но не сами карточки.</p>}
      {(mode === "login" || mode === "register") && (
        <div className="field">
          <label htmlFor="a-login">Логин</label>
          <input id="a-login" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus />
        </div>
      )}
      {mode === "password" && (
        <div className="field">
          <label htmlFor="a-current">Текущий пароль</label>
          <input id="a-current" type={show ? "text" : "password"} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus />
        </div>
      )}
      <div className="field">
        <label htmlFor="a-pass">{newPassword && mode !== "register" ? "Новый пароль" : "Пароль"}</label>
        <input
          id="a-pass"
          type={show ? "text" : "password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete={newPassword ? "new-password" : "current-password"}
          autoFocus={mode === "reset"}
        />
        {newPassword && <span className="note">Не короче 8 символов. Удобно: несколько слов подряд.</span>}
      </div>
      {first && (
        <div className="field">
          <label htmlFor="a-setup">Код настройки</label>
          <input id="a-setup" value={setup} onChange={(e) => setSetup(e.target.value)} autoCapitalize="none" spellCheck={false} autoComplete="off" />
          <span className="note">Показан в окне сервера при запуске. Защищает от того, чтобы администратором стал кто-то другой.</span>
        </div>
      )}
      {needsInvite && (
        <div className="field">
          <label htmlFor="a-invite">Код приглашения</label>
          <input id="a-invite" value={invite} onChange={(e) => setInvite(e.target.value.toUpperCase())} autoCapitalize="characters" spellCheck={false} placeholder="XXXXX-XXXXX" />
          <span className="note">Код выдаёт администратор сервера.</span>
        </div>
      )}
      <label className="note" style={{ display: "flex", gap: 8, alignItems: "center", cursor: "pointer" }}>
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Показать пароль
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="btn primary" style={{ minHeight: 48 }} disabled={busy}>
        {busy ? "Подождите…" : mode === "login" ? "Войти" : mode === "register" ? "Создать аккаунт" : "Сохранить пароль"}
      </button>
      {mode === "login" && <p className="note">Забыли пароль? Попросите администратора сервера прислать ссылку для сброса.</p>}
    </form>
  );
}
