import { useEffect, useRef, type ReactNode } from "react";
import { IconClose } from "./Icons";

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** Bottom sheet: closes by the ✕ button, the backdrop, Escape, or dragging the handle down. */
export function Sheet({ open, title, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const onGrab = (e: React.PointerEvent<HTMLDivElement>) => {
    const sheet = ref.current;
    if (!sheet) return;
    const y0 = e.clientY;
    let dy = 0;
    e.currentTarget.setPointerCapture(e.pointerId);
    sheet.classList.add("dragging");
    const target = e.currentTarget;
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      sheet.style.transform = `translateY(${dy}px)`;
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      sheet.classList.remove("dragging");
      sheet.style.transform = "";
      if (dy > 110) onClose();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <>
      <div className={`backdrop ${open ? "open" : ""}`} onClick={onClose} />
      <div ref={ref} className={`sheet ${open ? "open" : ""}`} role="dialog" aria-label={title} aria-hidden={!open} inert={!open}>
        <div className="grab" onPointerDown={onGrab} />
        <div className="sheet-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <IconClose />
          </button>
        </div>
        <div className="sheet-body">{open && children}</div>
      </div>
    </>
  );
}
