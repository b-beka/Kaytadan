import { useEffect, useState } from "react";
import { useAccount } from "../lib/account";
import { SyncRow } from "./AccountSection";

/** Is the server reachable, and is everything synced: checked on its own every half a minute while it is on screen. */
export function ServerStatus() {
  const { server, user, refresh } = useAccount();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === "visible" && refresh(), 30_000);
    return () => window.clearInterval(t);
  }, [refresh]);
  const check = async () => {
    setBusy(true);
    // long enough to see that something happened
    await Promise.all([refresh(), new Promise((r) => setTimeout(r, 400))]);
    setBusy(false);
  };

  const waiting = busy || server === "checking";
  const on = server === "online";
  return (
    <>
      <div className="label group-title">Состояние</div>
      <div className="set">
        <div className="set-row">
          <span aria-live="polite">
            <b>Сервер</b>
            <small className={waiting ? "" : `srv-state ${on ? "on" : ""}`}>{waiting ? "Проверяем…" : on ? "В сети" : "Не в сети"}</small>
          </span>
          <button className="link" onClick={check} disabled={waiting}>Проверить</button>
        </div>
        {user && on && <SyncRow />}
      </div>
      {!waiting && !on && (
        <p className="note" style={{ marginTop: 8 }}>
          {navigator.onLine
            ? "Карточки и тесты работают и без него. Синхронизация, комнаты и ИИ появятся, когда сервер включат."
            : "На этом устройстве нет интернета. Карточки и тесты работают и без него."}
        </p>
      )}
    </>
  );
}
