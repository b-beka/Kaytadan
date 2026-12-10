import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../lib/db";
import { useEnrich } from "../lib/enrich";
import { plural, useUi } from "../lib/ui";
import { setPrefs } from "../lib/db";
import { Sheet } from "./Sheet";

export function EnrichSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} title="Дополнение слов" onClose={onClose}>
      <EnrichBody />
    </Sheet>
  );
}

function EnrichBody() {
  const { available, ai, waiting, open, working, paused, accept, reject } = useEnrich();
  const { prefs, toast } = useUi();
  const recent = useLiveQuery(() => db.cards.orderBy("updatedAt").reverse().filter((c) => !!c.enrichedAt).limit(8).toArray(), []) ?? [];
  const cards = useLiveQuery(() => db.cards.bulkGet(open.map((s) => s.cardId)), [open.map((s) => s.id).join()]) ?? [];

  const status = !available
    ? "Нужен вход в аккаунт и связь с вашим сервером"
    : !prefs.autoEnrich
      ? "Выключено в настройках"
      : paused || (working ? `Ищем «${working}»…` : waiting ? `В очереди ${waiting} ${plural(waiting, "слово", "слова", "слов")}` : "Все слова проверены");

  return (
    <>
      <div className="set">
        <div className="set-row">
          <span>
            <b>Автодополнение</b>
            <small aria-live="polite">{status}</small>
          </span>
          <button
            className="switch"
            role="switch"
            aria-checked={prefs.autoEnrich}
            aria-label="Автодополнение"
            onClick={() => setPrefs((p) => ({ autoEnrich: !p.autoEnrich }))}
          />
        </div>
        <div className="set-row">
          <span>
            <b>Источники</b>
            <small>Free Dictionary, Wiktionary{ai ? " и локальный ИИ" : " · ИИ не подключён (см. docs/SERVER.md)"}</small>
          </span>
        </div>
      </div>
      <p className="note">Заполняются только пустые поля: транскрипция, часть речи, пример, произношение, значение{ai ? ", перевод" : ""}. То, что вы вписали сами, не меняется — исправления приходят как предложения.</p>
      <p className="note">Если на сервере настроен ИИ, во время занятия он добавляет простые предложения с переводом и короткое объяснение. Для этого слово, перевод и пример отправляются в сервис ИИ.</p>

      {open.length > 0 && (
        <>
          <span className="label">На проверку · {open.length}</span>
          <div className="list">
            {open.map((s, i) => (
              <div className="row-wrap" key={s.id}>
                <div className="sugg">
                  <b>{cards[i]?.word ?? s.from}</b>
                  <span className="muted">{s.note}</span>
                  <span>
                    {s.field === "word" ? "Слово" : "Перевод"}: <s>{s.from}</s> → <b>{s.to}</b>
                  </span>
                  <div className="sugg-acts">
                    <button className="btn" onClick={() => reject(s)}>Оставить</button>
                    <button className="btn primary" onClick={async () => toast((await accept(s)) ? `Исправлено: ${s.to}` : "Карточку уже изменили — предложение устарело")}>Исправить</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {recent.length > 0 && (
        <>
          <span className="label">Недавно дополнены</span>
          <div className="list">
            {recent.map((c) => (
              <div className="row-wrap" key={c.id}>
                <div className="sugg">
                  <b>{c.word}</b>
                  <span className="muted">
                    {[c.ipa, c.pos, c.example && `«${c.example}»`].filter(Boolean).join(" · ") || "в словарях не нашлось"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
