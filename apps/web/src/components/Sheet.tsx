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
  // parents pass a new onClose on every render; keep the latest without re-running the effect
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    // screen readers: remember where focus was, move it into the panel, give it back on close
    const before = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      if (!ref.current?.contains(document.activeElement)) ref.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    }, 320);
    // two panels may be open, one over the other: only the top one closes
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && [...document.querySelectorAll(".sheet.open")].at(-1) === ref.current && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [open]);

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
      <div ref={ref} className={`sheet ${open ? "open" : ""}`} role="dialog" aria-modal="true" aria-label={title} aria-hidden={!open} inert={!open}>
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
