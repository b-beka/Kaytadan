import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAccount } from "../lib/account";
import { useUi } from "../lib/ui";

// A daily reminder: this device subscribes to pushes from the own server at a chosen time.

const KEY = "kaytadan-reminder";
interface Saved {
  on: boolean;
  time: string;
}
const load = (): Saved => {
  try {
    return { on: false, time: "20:00", ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { on: false, time: "20:00" };
  }
};
const save = (s: Saved) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
};

function keyBytes(base64url: string): Uint8Array {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function subscription(create: boolean): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  const existing = await reg.pushManager.getSubscription();
  if (existing || !create) return existing;
  const { key } = await api<{ key: string }>("/api/push/key");
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource });
}

export function ReminderRow() {
  const { user, server } = useAccount();
  const { toast } = useUi();
  const [s, setS] = useState<Saved>(load);
  const [busy, setBusy] = useState(false);
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const register = async (time: string) => {
    const sub = await subscription(true);
    if (!sub) throw new Error("Сначала установите приложение или откройте его по HTTPS-адресу");
    await api("/api/push/subscribe", { body: { sub: sub.toJSON(), time, tz } });
  };

  const toggle = async () => {
    setBusy(true);
    try {
      if (!s.on) {
        if ((await Notification.requestPermission()) !== "granted") throw new Error("Разрешите уведомления для Kaytadan в настройках браузера");
        await register(s.time);
        const next = { ...s, on: true };
        setS(next);
        save(next);
        toast(`Напоминание каждый день в ${s.time}, если вы ещё не занимались`);
      } else {
        const sub = await subscription(false);
        if (sub) {
          await api("/api/push/unsubscribe", { body: { endpoint: sub.endpoint } }).catch(() => {});
          await sub.unsubscribe();
        }
        const next = { ...s, on: false };
        setS(next);
        save(next);
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeTime = async (time: string) => {
    const next = { ...s, time };
    setS(next);
    save(next);
    if (s.on) await register(time).catch((e) => toast((e as Error).message));
  };

  // keep the server's copy fresh (time zone changes, re-created subscriptions)
  useEffect(() => {
    if (s.on && user && server === "online" && supported) register(s.time).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, server]);

  const note = !supported
    ? "Этот браузер не поддерживает уведомления"
    : !user
      ? "Нужен вход в аккаунт на вашем сервере"
      : s.on
        ? `Каждый день в ${s.time}, если вы ещё не занимались`
        : "Уведомление, если сегодня ещё не занимались";

  return (
    <div className="set-row">
      <span>
        <b>Напоминание</b>
        <small>{note}</small>
      </span>
      <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
        {s.on && (
          <>
            <input type="time" value={s.time} onChange={(e) => e.target.value && changeTime(e.target.value)} aria-label="Время напоминания" className="time-input" />
            <button className="link" onClick={async () => toast((await api<{ sent: number }>("/api/push/test", { body: {} })).sent ? "Отправлено — проверьте уведомления" : "Не удалось отправить")}>Проверить</button>
          </>
        )}
        <button className="switch" role="switch" aria-checked={s.on} aria-label="Напоминание" disabled={busy || !supported || !user} onClick={toggle} />
      </span>
    </div>
  );
}
