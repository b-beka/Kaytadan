const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** Several topics or people to tick, with "everything" at once. */
export function PickList({ label, items, value, onChange }: { label: string; items: { id: string; name: string; hint?: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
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
