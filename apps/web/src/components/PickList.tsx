import { Fragment } from "react";

const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

type PickItem = { id: string; name: string; hint?: string; /** items of one folder come together under its name, which ticks them all */ group?: string };

/** Several topics or people to tick, with "everything" at once (and a whole folder at once). */
export function PickList({ label, items, value, onChange }: { label: string; items: PickItem[]; value: string[]; onChange: (ids: string[]) => void }) {
  const all = items.length > 0 && items.every((x) => value.includes(x.id));
  return (
    <fieldset className="pick">
      <legend>{label}</legend>
      {items.length > 1 && (
        <button type="button" className="link-btn" onClick={() => onChange(all ? [] : items.map((x) => x.id))}>{all ? "Снять всё" : "Выбрать всё"}</button>
      )}
      <div className="pick-list">
        {items.map((x, i) => {
          const head = x.group && x.group !== items[i - 1]?.group ? x.group : null;
          const members = head ? items.filter((y) => y.group === head).map((y) => y.id) : [];
          const on = members.filter((id) => value.includes(id)).length;
          return (
            <Fragment key={x.id}>
              {head && members.length > 1 && (
                <label className="check-row group">
                  <input
                    type="checkbox"
                    checked={on === members.length}
                    ref={(el) => { if (el) el.indeterminate = on > 0 && on < members.length; }}
                    onChange={() => onChange(on === members.length ? value.filter((id) => !members.includes(id)) : [...new Set([...value, ...members])])}
                  />
                  <span><b>{head}</b><small>все темы папки</small></span>
                </label>
              )}
              <label className={`check-row ${x.group && members.length !== 1 ? "in-group" : ""}`}>
                <input type="checkbox" checked={value.includes(x.id)} onChange={() => onChange(toggle(value, x.id))} />
                <span>{x.name}{x.hint && <small>{x.hint}</small>}</span>
              </label>
            </Fragment>
          );
        })}
      </div>
    </fieldset>
  );
}
