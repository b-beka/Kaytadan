import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { plural, useUi } from "../lib/ui";
import { Sheet } from "./Sheet";

export interface Person { id: string; login: string; owner: boolean }
/** The people a shared topic is for; null = everyone in the room. */
export type Audience = string[] | null;

/** Nobody is picked yet: there is nothing to save. */
export const audienceReady = (a: Audience) => a === null || a.length > 0;
export const audienceText = (a: Audience) => (a ? `для ${a.length} ${plural(a.length, "человека", "человек", "человек")}` : "видят все");

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

function PickList({ label, items, value, onChange }: { label: string; items: { id: string; name: string; hint?: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
  const all = items.length > 0 && items.every((x) => value.includes(x.id));
  return (
    <fieldset className="pick">
      <legend>{label}</legend>
      {items.length > 1 && (
        <button type="button" className="link-btn" onClick={() => onChange(all ? [] : items.map((x) => x.id))}>{all ? "Снять всё" : "Выбрать всё"}</button>
      )}
      <div className="pick-list">
        {items.map((x) => (
          <label className="check-row" key={x.id}>
            <input type="checkbox" checked={value.includes(x.id)} onChange={() => onChange(toggle(value, x.id))} />
            <span>{x.name}{x.hint && <small>{x.hint}</small>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** "Everyone" or the chosen members. */
export function AudiencePicker({ people, value, onChange }: { people: Person[]; value: Audience; onChange: (a: Audience) => void }) {
  const others = people.filter((p) => !p.owner);
  return (
    <div className="field">
      <label id="audience-label">Кому видно</label>
      <div className="seg" role="group" aria-labelledby="audience-label" style={{ ["--n" as string]: 2 }}>
        <button type="button" aria-pressed={!value} onClick={() => onChange(null)}>Всем</button>
        <button type="button" aria-pressed={!!value} onClick={() => value ?? onChange([])}>Выбранным</button>
      </div>
      {!value && <span className="note">Видят все участники и те, кто придёт позже.</span>}
      {value && !others.length && <span className="note">В комнате пока только вы. Сначала пригласите людей по ссылке.</span>}
      {value && !!others.length && (
        <>
          <PickList label="Люди" items={others.map((p) => ({ id: p.id, name: p.login }))} value={value} onChange={onChange} />
          <span className="note">Остальные тему не увидят. Админ комнаты и тот, кто её добавил, видят её всегда.</span>
        </>
      )}
    </div>
  );
}

export interface AccessDeck { id: string; name: string; for?: Audience }

/** The room admin gives one or several topics to everyone or to chosen people. */
export function AccessSheet({ open, roomId, decks, people, start, onClose, onSaved }: {
  open: boolean; roomId: string; decks: AccessDeck[]; people: Person[]; start: string[]; onClose: () => void; onSaved: () => void;
}) {
  const { toast } = useUi();
  const [picked, setPicked] = useState<string[]>([]);
  // until the person chooses people themselves, the form shows what the picked topics have now
  const [chosen, setChosen] = useState<Audience | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setPicked(start);
    setChosen(undefined);
    // "start" is read once, when the sheet opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const current = decks.filter((d) => picked.includes(d.id)).map((d) => d.for ?? null);
  const key = (a: Audience) => (a ? [...a].sort().join() : "all");
  const mixed = new Set(current.map(key)).size > 1;
  const value = chosen !== undefined ? chosen : mixed ? [] : (current[0] ?? null);

  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/rooms/${roomId}/decks/access`, { body: { decks: picked, for: value } });
      toast("Доступ сохранён");
      onSaved();
      onClose();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Не получилось сохранить");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="Кому видны темы" onClose={onClose}>
      <div style={{ display: "grid", gap: 14 }}>
        {decks.length > 1 && (
          <PickList label="Темы" items={decks.map((d) => ({ id: d.id, name: d.name, hint: audienceText(d.for ?? null) }))} value={picked} onChange={setPicked} />
        )}
        {mixed && <span className="note">Сейчас у этих тем разный доступ. После сохранения он станет одинаковым.</span>}
        <AudiencePicker people={people} value={value} onChange={setChosen} />
        <button className="btn primary" disabled={busy || !picked.length || !audienceReady(value)} onClick={save}>
          {!picked.length ? "Выберите тему" : !audienceReady(value) ? "Выберите людей" : "Сохранить"}
        </button>
      </div>
    </Sheet>
  );
}
