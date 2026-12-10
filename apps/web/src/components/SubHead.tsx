import type { ReactNode } from "react";
import { IconBack } from "./Icons";

/** Heading of an inner page: back arrow, title, optional buttons on the right. */
export function SubHead({ title, note, onBack, children }: { title: string; note?: string; onBack: () => void; children?: ReactNode }) {
  return (
    <div className="room-head page-head">
      <button className="icon-btn" onClick={onBack} aria-label="Назад"><IconBack /></button>
      <div className="t">
        <b role="heading" aria-level={2}>{title}</b>
        {note && <small>{note}</small>}
      </div>
      {children ?? <span />}
    </div>
  );
}
