import { useEffect, useState } from "react";
import type { Deck } from "@kaytadan/core";
import { saveGroup } from "../lib/groups";
import { useUi } from "../lib/ui";
import { PickList } from "./PickList";
import { Sheet } from "./Sheet";

/** Make a folder of topics, or change one: its name and what is inside. */
export function GroupSheet({ open, name: old, decks, onClose }: { open: boolean; name?: string; decks: Deck[]; onClose: () => void }) {
  const { toast } = useUi();
  const [name, setName] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    setName(old ?? "");
    setIds(old === undefined ? [] : decks.filter((d) => d.group === old).map((d) => d.id));
    // the form is filled once, when the sheet opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || !ids.length) return;
    await saveGroup(n, ids, old);
    toast(old === undefined ? `Папка «${n}» готова` : "Папка сохранена");
    onClose();
  };
  const dissolve = async () => {
    await saveGroup(old!, [], old);
    toast(`Папка «${old}» убрана, темы на месте`);
    onClose();
  };

  return (
    <Sheet open={open} title={old === undefined ? "Новая папка" : "Папка"} onClose={onClose}>
      <form style={{ display: "grid", gap: 14 }} onSubmit={save}>
        <div className="field">
          <label htmlFor="group-name">Название</label>
          <input id="group-name" value={name} maxLength={60} placeholder="Например, Английский" onChange={(e) => setName(e.target.value)} />
          <span className="note">Темы в папке остаются отдельными. Их можно учить по одной или все вместе.</span>
        </div>
        <PickList
          label="Темы"
          items={decks.map((d) => ({ id: d.id, name: d.name, hint: d.group && d.group !== old ? `сейчас в папке «${d.group}»` : undefined }))}
          value={ids}
          onChange={setIds}
        />
        <button className="btn primary" disabled={!name.trim() || !ids.length}>{!ids.length ? "Выберите темы" : "Сохранить"}</button>
        {old !== undefined && <button type="button" className="btn" onClick={dissolve}>Убрать папку, темы оставить</button>}
      </form>
    </Sheet>
  );
}
