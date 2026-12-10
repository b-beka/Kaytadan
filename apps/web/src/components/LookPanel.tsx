import { useEffect, useRef, useState } from "react";
import {
  PALETTES,
  PALETTE_GROUPS,
  clamp,
  colorAt,
  fillCss,
  hex2rgba,
  hsl2rgb,
  hsv2rgb,
  lookVars,
  normHex,
  rgb2hex,
  rgb2hsl,
  rgb2hsv,
  rgbaCss,
  solid,
  sortedStops,
  DEFAULT_LOOK,
  type Fill,
  type Look,
  type LookStyle,
  type Palette,
  type PaletteGroup,
} from "@kaytadan/core";
import { useUi } from "../lib/ui";
import { IconEyedrop } from "./Icons";

const STYLE_NAMES: [LookStyle, string][] = [["cards", "Карточки"], ["minimal", "Минимализм"], ["glass", "Стекло"]];
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

const samePalette = (p: Palette, cur: string) => JSON.stringify([p.accent, p.base]) === cur;
/** in the last two groups a name continues the group's: "Чёрный" + "и лайм" */
const fullName = (p: Palette) => (p.group === "black" ? `Чёрный ${p.name}` : p.group === "white" ? `Белый ${p.name}` : p.name);

/** A tiny screen in the palette's colors: a card with a word and a button. */
function PalettePreview({ p }: { p: Palette }) {
  const v = lookVars({ ...DEFAULT_LOOK, accent: p.accent, base: p.base }).vars;
  return (
    <i className="pal-pv" aria-hidden="true" style={{ background: p.base ? fillCss(p.base) : "#f4f4f2", "--pc": v["--card"] ?? "#ffffff", "--pi": v["--ink"] ?? "#17191e", "--pa": p.accent ? fillCss(p.accent) : "#23395d" } as React.CSSProperties}>
      <b />
      <u />
    </i>
  );
}

export function LookPanel() {
  const { look, setLook, toast, haptic } = useUi();
  const cur = JSON.stringify([look.accent, look.base]);
  // opens on the set the current colors are from
  const [group, setGroup] = useState<PaletteGroup>(() => PALETTES.find((p) => samePalette(p, cur))?.group ?? "calm");
  const resolvedMode = look.base ? null : look.mode;

  return (
    <div className="look">
      <div className="stiles">
        {STYLE_NAMES.map(([s, n]) => (
          <button key={s} className="stile" aria-pressed={look.style === s} onClick={() => { setLook((l) => ({ ...l, style: s })); haptic(6); }}>
            <span className={`pv pv-${s}`} />
            {n}
          </button>
        ))}
      </div>
      <div className="seg" role="group" aria-label="Тема">
        {([["light", "Светлая"], ["dark", "Тёмная"], ["system", "Авто"]] as const).map(([m, n]) => (
          <button key={m} aria-pressed={resolvedMode === m} onClick={() => setLook((l) => ({ ...l, mode: m, base: null, accent: PALETTES.some((p) => samePalette(p, cur)) ? null : l.accent }))}>{n}</button>
        ))}
      </div>
      <div className="pals">
        <div className="seg" style={{ "--n": PALETTE_GROUPS.length } as React.CSSProperties} role="group" aria-label="Набор цветов">
          {PALETTE_GROUPS.map(([g, n]) => (
            <button key={g} aria-pressed={group === g} onClick={() => setGroup(g)}>{n}</button>
          ))}
        </div>
        <div className="pal-grid">
          {PALETTES.filter((p) => p.group === group).map((p) => (
            <button
              key={p.name}
              className="pal"
              aria-label={fullName(p)}
              aria-pressed={samePalette(p, cur)}
              onClick={() => { setLook((l) => ({ ...l, accent: clone(p.accent), base: clone(p.base) })); haptic(6); }}
            >
              <PalettePreview p={p} />
              <span>{p.name}</span>
            </button>
          ))}
        </div>
      </div>
      <details className="more">
        <summary>Свои цвета и градиенты</summary>
        <ColorEditor />
      </details>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span className="muted" style={{ fontSize: 12.5 }}>{look.base ? "Тема подобрана по яркости фона" : "Сохраняется на этом устройстве"}</span>
        <button className="link-btn" onClick={() => { setLook({ ...DEFAULT_LOOK }); toast("Оформление сброшено"); }}>Сбросить</button>
      </div>
    </div>
  );
}

type Target = "accent" | "base";
interface Hsva { h: number; s: number; v: number; a: number }

function ColorEditor() {
  const { look, setLook } = useUi();
  const [target, setTarget] = useState<Target>("accent");
  const [stop, setStop] = useState(0);
  const [fmt, setFmt] = useState<"hex" | "rgb" | "hsl">("hex");
  const [hsv, setHsv] = useState<Hsva>({ h: 0, s: 0, v: 0, a: 1 });
  const self = useRef(false);

  const tokenFill = (t: Target): Fill =>
    solid(normHex(getComputedStyle(document.documentElement).getPropertyValue(t === "accent" ? "--accent" : "--bg")) ?? "#888888");
  const fill = look[target] ?? tokenFill(target);
  const stopIdx = fill.kind === "solid" ? 0 : Math.min(stop, fill.stops.length - 1);

  // Load the selected stop's color unless the change came from this editor
  useEffect(() => {
    if (self.current) {
      self.current = false;
      return;
    }
    const c = fill.stops[stopIdx].c;
    const h = rgb2hsv(c);
    setHsv((prev) => ({ ...h, h: h.s === 0 || h.v === 0 ? prev.h : h.h, a: c.a }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(look[target]), target, stopIdx]);

  const writeFill = (mut: (f: Fill) => void, fromEditor = true) => {
    self.current = fromEditor;
    setLook((l) => {
      const f = clone(l[target] ?? tokenFill(target));
      mut(f);
      return { ...l, [target]: f } as Look;
    });
  };
  const commit = (next: Hsva) => {
    setHsv(next);
    writeFill((f) => {
      f.stops[stopIdx].c = { ...hsv2rgb(next.h, next.s, next.v), a: +next.a.toFixed(2) };
    });
  };

  const drag = (fn: (x: number, y: number) => void) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent | React.PointerEvent) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      fn(clamp((ev.clientX - r.left) / r.width), clamp((ev.clientY - r.top) / r.height));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    move(e);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const keys = (fn: (dx: number, dy: number) => void) => (e: React.KeyboardEvent) => {
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
    if (!d) return;
    e.preventDefault();
    const m = e.shiftKey ? 10 : 1;
    fn(d[0] * m, d[1] * m);
  };

  const onBar = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const bar = e.currentTarget;
    const r = bar.getBoundingClientRect();
    if (!r.width) return;
    const pos = (x: number) => Math.round(clamp((x - r.left) / r.width) * 100);
    const hit = (e.target as HTMLElement).closest<HTMLElement>(".gstop");
    let idx: number;
    if (hit) idx = Number(hit.dataset.i);
    else {
      const p = pos(e.clientX);
      idx = fill.stops.length;
      writeFill((f) => f.stops.push({ c: colorAt(f, p), p }), false);
    }
    setStop(idx);
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => writeFill((f) => { if (f.stops[idx]) f.stops[idx].p = pos(ev.clientX); });
    const up = () => {
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
      bar.removeEventListener("pointercancel", up);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
    bar.addEventListener("pointercancel", up);
  };

  const setKind = (k: Fill["kind"]) =>
    writeFill((f) => {
      if (k !== "solid" && f.stops.length < 2) {
        const h = rgb2hsv(f.stops[0].c);
        f.stops[0].p = 0;
        f.stops.push({ c: { ...hsv2rgb((h.h + 45) % 360, Math.max(h.s, 0.35), Math.max(h.v, 0.6)), a: 1 }, p: 100 });
      }
      f.kind = k;
    }, false);

  const rgb = hsv2rgb(hsv.h, hsv.s, hsv.v);
  const hex = rgb2hex(rgb);
  const readFields = (form: HTMLElement) => {
    const val = (n: string) => (form.querySelector<HTMLInputElement>(`[name="${n}"]`)?.value ?? "");
    let c: { r: number; g: number; b: number } | null = null;
    let a = clamp((Number(val("a")) || 0) / 100);
    if (fmt === "hex") {
      const h = normHex(val("hex"));
      if (h) {
        const x = hex2rgba(h);
        c = x;
        if (h.length > 7) a = x.a;
      }
    } else {
      const n = [val("c0"), val("c1"), val("c2")].map((v) => Number(v) || 0);
      c = fmt === "rgb" ? { r: clamp(n[0], 0, 255), g: clamp(n[1], 0, 255), b: clamp(n[2], 0, 255) } : hsl2rgb(clamp(n[0], 0, 360), clamp(n[1], 0, 100) / 100, clamp(n[2], 0, 100) / 100);
    }
    const h = c ? rgb2hsv(c) : hsv;
    commit({ h: h.s === 0 || h.v === 0 ? hsv.h : h.h, s: h.s, v: h.v, a });
  };
  const hsl = rgb2hsl(rgb);
  const fieldKey = `${fmt}-${hex}-${hsv.a}`;
  const hasEyedrop = typeof window !== "undefined" && "EyeDropper" in window;

  return (
    <div className="ed">
      <div className="seg" style={{ "--n": 2 } as React.CSSProperties} role="group" aria-label="Что красить">
        <button aria-pressed={target === "accent"} onClick={() => { setTarget("accent"); setStop(0); }}>Акцент</button>
        <button aria-pressed={target === "base"} onClick={() => { setTarget("base"); setStop(0); }}>Фон</button>
      </div>
      <div className="seg" role="group" aria-label="Тип заливки">
        {([["solid", "Сплошной"], ["linear", "Линейный"], ["radial", "Радиальный"]] as const).map(([k, n]) => (
          <button key={k} aria-pressed={fill.kind === k} onClick={() => setKind(k)}>{n}</button>
        ))}
      </div>
      {fill.kind !== "solid" && (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="gbar chk" tabIndex={0} aria-label="Точки градиента: нажмите на полосу, чтобы добавить точку" onPointerDown={onBar}
            onKeyDown={(e) => {
              if ((e.key === "Delete" || e.key === "Backspace") && fill.stops.length > 2) {
                e.preventDefault();
                writeFill((f) => f.stops.splice(stopIdx, 1), false);
                setStop(0);
              }
            }}>
            <div className="fill" style={{ background: `linear-gradient(90deg, ${sortedStops(fill).map((s) => `${rgbaCss(s.c)} ${s.p}%`).join(", ")})` }} />
            {fill.stops.map((s, i) => (
              <button key={i} className="gstop" data-i={i} tabIndex={-1} aria-pressed={i === stopIdx} aria-label={`Точка ${i + 1}, ${s.p}%`} style={{ left: `${s.p}%`, background: rgbaCss({ ...s.c, a: 1 }) }} />
            ))}
          </div>
          <div className="grow">
            {fill.kind === "linear" && (
              <>
                <span>Угол</span>
                <input type="range" min={0} max={360} value={fill.angle} aria-label="Угол градиента" onChange={(e) => writeFill((f) => { f.angle = Number(e.target.value); })} />
                <input type="number" min={0} max={360} value={fill.angle} aria-label="Угол, градусы" onChange={(e) => writeFill((f) => { f.angle = Math.round(clamp(Number(e.target.value) || 0, 0, 360)); })} />
              </>
            )}
            <button className="link-btn" disabled={fill.stops.length <= 2} onClick={() => { writeFill((f) => f.stops.splice(stopIdx, 1), false); setStop(0); }}>Удалить точку</button>
          </div>
        </div>
      )}
      <div className="sv" tabIndex={0} aria-label="Насыщенность и яркость" style={{ "--h": hsv.h } as React.CSSProperties}
        onPointerDown={drag((x, y) => commit({ ...hsv, s: x, v: 1 - y }))}
        onKeyDown={keys((dx, dy) => commit({ ...hsv, s: clamp(hsv.s + dx / 100), v: clamp(hsv.v - dy / 100) }))}>
        <div className="thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hex }} />
      </div>
      <div className="sliders">
        <button className="icon-btn eyedrop" aria-label="Пипетка" style={{ visibility: hasEyedrop ? "visible" : "hidden" }}
          onClick={async () => {
            try {
              // EyeDropper exists in Chromium browsers only
              const res = await new (window as unknown as { EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper().open();
              const h = rgb2hsv(hex2rgba(res.sRGBHex));
              commit({ ...h, a: hsv.a });
            } catch {
              /* cancelled */
            }
          }}>
          <IconEyedrop />
        </button>
        <div className="sl-col">
          <div className="sl hue" tabIndex={0} aria-label="Оттенок"
            onPointerDown={drag((x) => commit({ ...hsv, h: x * 360 }))}
            onKeyDown={keys((dx) => commit({ ...hsv, h: clamp(hsv.h + dx, 0, 360) }))}>
            <div className="knob" style={{ left: `${(hsv.h / 360) * 100}%` }} />
          </div>
          <div className="sl chk" tabIndex={0} aria-label="Непрозрачность"
            onPointerDown={drag((x) => commit({ ...hsv, a: x }))}
            onKeyDown={keys((dx) => commit({ ...hsv, a: clamp(hsv.a + dx / 100) }))}>
            <div className="fill" style={{ background: `linear-gradient(90deg, rgba(${rgb.r},${rgb.g},${rgb.b},0), ${hex})` }} />
            <div className="knob" style={{ left: `${hsv.a * 100}%` }} />
          </div>
        </div>
        <div className="prev chk"><div className="fill" style={{ background: rgbaCss({ ...rgb, a: hsv.a }) }} /></div>
      </div>
      <div className="fields" key={fieldKey}
        onChange={(e) => {
          const t = e.target as unknown as HTMLSelectElement;
          if (t.tagName === "SELECT") setFmt(t.value as typeof fmt);
        }}
        onBlur={(e) => (e.target as HTMLElement).tagName === "INPUT" && readFields(e.currentTarget)}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && readFields(e.currentTarget)}>
        <select defaultValue={fmt} aria-label="Формат цвета">
          <option value="hex">HEX</option>
          <option value="rgb">RGB</option>
          <option value="hsl">HSL</option>
        </select>
        {fmt === "hex" ? (
          <input name="hex" className="wide" defaultValue={hex.toUpperCase()} aria-label="HEX" spellCheck={false} maxLength={9} />
        ) : fmt === "rgb" ? (
          <>
            <input name="c0" type="number" min={0} max={255} defaultValue={rgb.r} aria-label="R" />
            <input name="c1" type="number" min={0} max={255} defaultValue={rgb.g} aria-label="G" />
            <input name="c2" type="number" min={0} max={255} defaultValue={rgb.b} aria-label="B" />
          </>
        ) : (
          <>
            <input name="c0" type="number" min={0} max={360} defaultValue={Math.round(hsv.h)} aria-label="Оттенок" />
            <input name="c1" type="number" min={0} max={100} defaultValue={Math.round(hsl.s * 100)} aria-label="Насыщенность %" />
            <input name="c2" type="number" min={0} max={100} defaultValue={Math.round(hsl.l * 100)} aria-label="Светлота %" />
          </>
        )}
        <span className="pct"><input name="a" type="number" min={0} max={100} defaultValue={Math.round(hsv.a * 100)} aria-label="Непрозрачность %" /></span>
      </div>
    </div>
  );
}
