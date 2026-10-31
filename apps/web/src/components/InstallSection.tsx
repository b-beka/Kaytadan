import { useEffect, useState } from "react";
import { canInstall, isIos, isStandalone, onPwaChange, promptInstall } from "../lib/pwa";
import { useUi } from "../lib/ui";

/** "Install the app": a real button where the browser allows it, short instructions elsewhere. */
export function InstallSection() {
  const { toast } = useUi();
  const [, force] = useState(0);
  useEffect(() => onPwaChange(() => force((n) => n + 1)), []);

  const standalone = isStandalone();
  const secure = window.isSecureContext;

  let body;
  if (standalone) {
    body = (
      <div className="set-row">
        <span><b>Приложение установлено</b><small>Работает без интернета, обновляется само</small></span>
      </div>
    );
  } else if (canInstall()) {
    body = (
      <div className="set-row">
        <span><b>Установить приложение</b><small>Значок на рабочем столе или главном экране, своё окно, работа без интернета</small></span>
        <button className="link" onClick={async () => toast((await promptInstall()) ? "Kaytadan установлен" : "Установку можно сделать позже")}>Установить</button>
      </div>
    );
  } else if (isIos()) {
    body = (
      <div className="set-row">
        <span>
          <b>Установить на iPhone</b>
          <small>В Safari нажмите «Поделиться» (квадрат со стрелкой) → «На экран „Домой“» → «Добавить».</small>
        </span>
      </div>
    );
  } else {
    body = (
      <div className="set-row">
        <span>
          <b>Установить приложение</b>
          <small>
            {secure
              ? "Откройте этот адрес в Chrome или Edge: в адресной строке появится значок «Установить» (на Android — «Добавить на главный экран»)."
              : "Установка работает по адресу с HTTPS — подключите Tailscale по инструкции docs/SERVER.md."}
          </small>
        </span>
      </div>
    );
  }

  return (
    <>
      <span className="label group-title">Приложение</span>
      <div className="set">{body}</div>
    </>
  );
}
