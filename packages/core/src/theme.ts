// Look engine: styles, light/dark, palettes and custom fills (solid or gradient).

export type LookStyle = "cards" | "minimal" | "glass";
export type LookMode = "light" | "dark" | "system";
export interface Rgba { r: number; g: number; b: number; a: number }
export interface Stop { c: Rgba; p: number }
export interface Fill { kind: "solid" | "linear" | "radial"; angle: number; stops: Stop[] }
export interface Look { style: LookStyle; mode: LookMode; accent: Fill | null; base: Fill | null }

export const STYLES: LookStyle[] = ["cards", "minimal", "glass"];
export const DEFAULT_LOOK: Look = { style: "cards", mode: "system", accent: null, base: null };

export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

export function normHex(v: string | null | undefined): string | null {
  let s = (v ?? "").trim();
  if (!s) return null;
  if (!s.startsWith("#")) s = "#" + s;
  if (/^#[0-9a-f]{3}$/i.test(s)) s = "#" + [...s.slice(1)].map((c) => c + c).join("");
  return /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? s.toLowerCase() : null;
}
export function hex2rgba(h: string): Rgba {
  const n = normHex(h) ?? "#888888";
  const v = [1, 3, 5, 7].map((i) => parseInt(n.slice(i, i + 2), 16));
  return { r: v[0], g: v[1], b: v[2], a: n.length > 7 ? +(v[3] / 255).toFixed(2) : 1 };
}
const hx = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0");
export const rgb2hex = (c: { r: number; g: number; b: number }) => "#" + hx(c.r) + hx(c.g) + hx(c.b);
export const rgbaCss = (c: Rgba) => `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;

export function luminance(hex: string): number {
  const c = hex2rgba(hex);
  const [r, g, b] = [c.r, c.g, c.b].map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast of two opaque colors, 1 to 21 */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** t = 0 gives a, t = 1 gives b */
export function mixHex(a: string, b: string, t: number): string {
  const x = hex2rgba(a), y = hex2rgba(b);
  return rgb2hex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}
/** Moves a color toward `to` (white or ink) just far enough to be readable on all the given backgrounds. */
export function readable(color: string, on: string[], min: number, to: string): string {
  for (let t = 0; t < 1; t += 0.04) {
    const c = mixHex(color, to, t);
    if (on.every((b) => contrast(c, b) >= min)) return c;
  }
  return to;
}
export function rgb2hsv({ r, g, b }: { r: number; g: number; b: number }) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: mx ? d / mx : 0, v: mx };
}
export function hsv2rgb(h: number, s: number, v: number) {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(Math.min(k, 4 - k, 1), 0);
  };
  return { r: Math.round(f(5) * 255), g: Math.round(f(3) * 255), b: Math.round(f(1) * 255) };
}
export function rgb2hsl(c: { r: number; g: number; b: number }) {
  const { h } = rgb2hsv(c);
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  return { h, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
}
export function hsl2rgb(h: number, s: number, l: number) {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
  };
  return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255) };
}

export const solid = (hex: string): Fill => ({ kind: "solid", angle: 90, stops: [{ c: hex2rgba(hex), p: 0 }] });
export const gradient = (kind: "linear" | "radial", angle: number, stops: [string, number][]): Fill => ({
  kind,
  angle,
  stops: stops.map(([h, p]) => ({ c: hex2rgba(h), p })),
});
export const sortedStops = (f: Fill) => [...f.stops].sort((x, y) => x.p - y.p);

export function fillCss(f: Fill): string {
  if (f.kind === "solid") return rgbaCss(f.stops[0].c);
  const st = sortedStops(f).map((s) => `${rgbaCss(s.c)} ${s.p}%`).join(", ");
  return f.kind === "linear" ? `linear-gradient(${f.angle}deg, ${st})` : `radial-gradient(circle at 50% 50%, ${st})`;
}
export function averageHex(f: Fill): string {
  const st = f.kind === "solid" ? [f.stops[0]] : f.stops;
  const s = st.reduce((a, x) => ({ r: a.r + x.c.r, g: a.g + x.c.g, b: a.b + x.c.b }), { r: 0, g: 0, b: 0 });
  return rgb2hex({ r: s.r / st.length, g: s.g / st.length, b: s.b / st.length });
}
export function colorAt(f: Fill, p: number): Rgba {
  const st = sortedStops(f);
  if (p <= st[0].p) return { ...st[0].c };
  for (let i = 1; i < st.length; i++) {
    if (p <= st[i].p) {
      const a = st[i - 1], b = st[i], t = (p - a.p) / (b.p - a.p || 1);
      const m = (k: keyof Rgba) => a.c[k] + (b.c[k] - a.c[k]) * t;
      return { r: Math.round(m("r")), g: Math.round(m("g")), b: Math.round(m("b")), a: +m("a").toFixed(2) };
    }
  }
  return { ...st[st.length - 1].c };
}

export type PaletteGroup = "calm" | "duo" | "black" | "white";
export interface Palette { name: string; group: PaletteGroup; accent: Fill | null; base: Fill | null }
export const PALETTE_GROUPS: [PaletteGroup, string][] = [["calm", "Спокойные"], ["duo", "Дуэты"], ["black", "Чёрный +"], ["white", "Белый +"]];

const group = (g: PaletteGroup, list: [name: string, base: Fill | string | null, accent: string | null][]): Palette[] =>
  list.map(([name, base, accent]) => ({ name, group: g, accent: accent ? solid(accent) : null, base: typeof base === "string" ? solid(base) : base }));
const on = (base: string, list: [string, string][]) => list.map(([name, accent]): [string, string, string] => [name, base, accent]);

export const PALETTES: Palette[] = [
  ...group("calm", [
    ["Чернила", null, null],
    ["Графит", "#f2f2f0", "#2b2d31"],
    ["Лес", "#f3f5f2", "#2f5d50"],
    ["Бордо", "#f6f3f2", "#7a2e3a"],
    ["Морской", "#f3f5f8", "#1f4e79"],
    ["Бумага", "#f1efea", "#3a3631"],
    ["Ночь", "#111213", "#c9d2de"],
    ["Туман", gradient("linear", 180, [["#e9edf2", 0], ["#f6f6f4", 100]]), "#2b3a4f"],
    ["Сумерки", gradient("radial", 0, [["#1d2026", 0], ["#0f1012", 100]]), "#d5dbe4"],
  ]),
  // two colors that carry the whole screen: the first is the background, the second the buttons
  ...group("duo", [
    ["Синий и лайм", "#1c2f9c", "#d3f04a"],
    ["Голубой и белый", "#dcebf8", "#1d63ad"],
    ["Зелёный и синий", "#dfeee4", "#1f4fa3"],
    ["Синий и мята", "#10284a", "#86dcb6"],
    ["Синий и оранжевый", "#14264d", "#ff9d5c"],
    ["Изумруд и золото", "#0d3b32", "#e2bd6c"],
    ["Бордо и розовый", "#4b1525", "#f4b6c3"],
    ["Шоколад и голубой", "#33221b", "#a8cfec"],
    ["Слива и персик", "#39203f", "#ffb892"],
    ["Терракота и крем", "#f6eadd", "#a9432a"],
    ["Олива и крем", "#eff0df", "#55662a"],
    ["Розовый и вишня", "#fae6ea", "#9c1f43"],
  ]),
  ...group("black", on("#0d0d0e", [
    ["и белый", "#f3f3f1"],
    ["и бежевый", "#dcc6a6"],
    ["и лайм", "#d3f04a"],
    ["и жёлтый", "#f5cd47"],
    ["и оранжевый", "#ff914d"],
    ["и красный", "#f26a5e"],
    ["и розовый", "#f3a4be"],
    ["и сиреневый", "#bcaaf2"],
    ["и синий", "#82aaff"],
    ["и голубой", "#a3d6f7"],
    ["и бирюзовый", "#66cfd0"],
    ["и зелёный", "#6fd098"],
  ])),
  ...group("white", on("#fcfcfc", [
    ["и чёрный", "#18181b"],
    ["и синий", "#1f45d6"],
    ["и голубой", "#1b76b8"],
    ["и бирюзовый", "#0c7480"],
    ["и зелёный", "#17764a"],
    ["и оливковый", "#5c6a1c"],
    ["и оранжевый", "#bd4f0c"],
    ["и красный", "#c92f2b"],
    ["и бордовый", "#7d1f35"],
    ["и розовый", "#c0326e"],
    ["и фиолетовый", "#6742bd"],
    ["и коричневый", "#74492f"],
  ])),
];

export function isValidFill(f: unknown): f is Fill | null {
  if (f === null) return true;
  const x = f as Fill;
  return !!x && Array.isArray(x.stops) && x.stops.length > 0 &&
    x.stops.every((s) => [s.c?.r, s.c?.g, s.c?.b, s.c?.a, s.p].every(Number.isFinite));
}
export function sanitizeLook(v: unknown): Look {
  const x = v as Partial<Look> | null;
  if (!x || !STYLES.includes(x.style as LookStyle)) return { ...DEFAULT_LOOK };
  return {
    style: x.style as LookStyle,
    mode: x.mode === "light" || x.mode === "dark" ? x.mode : "system",
    accent: isValidFill(x.accent ?? null) ? (x.accent ?? null) : null,
    base: isValidFill(x.base ?? null) ? (x.base ?? null) : null,
  };
}

/** the same values as in styles.css */
const GRADES_LIGHT = { "--again": "#b4473c", "--hard": "#9a6b24", "--good": "#3b7352", "--easy": "#355f8c" };
const GRADES_DARK = { "--again": "#d68a80", "--hard": "#cfa66a", "--good": "#8dbb9d", "--easy": "#93acd0" };

/**
 * CSS custom properties that a look overrides, and the resolved light/dark mode.
 * `mode` is null when the system setting should decide.
 */
export function lookVars(look: Look): { vars: Record<string, string>; mode: "light" | "dark" | null } {
  const vars: Record<string, string> = {};
  let mode: "light" | "dark" | null = look.mode === "system" ? null : look.mode;
  if (look.base) {
    const b = averageHex(look.base);
    const dark = luminance(b) < 0.18;
    const mix = (other: string, part: number) => mixHex(other, b, part / 100); // like color-mix(b part%, other)
    mode = dark ? "dark" : "light";
    vars["--bg"] = b;
    vars["--bg-fill"] = look.base.kind === "solid" ? b : `${fillCss(look.base)}, ${b}`;
    const light = "#f2f4f8", deep = "#12161f", far = dark ? "#ffffff" : "#0b0d12";
    const card = dark ? mix("#ffffff", 88) : mix("#ffffff", 15);
    const under = [b, card];
    vars["--surface"] = dark ? mix("#ffffff", 94) : mix("#ffffff", 55);
    vars["--card"] = card;
    vars["--ink"] = readable(dark ? mix(light, 8) : mix(deep, 10), under, 7, far);
    vars["--muted"] = readable(dark ? mix(light, 38) : mix(deep, 40), under, 4.5, far);
    vars["--faint"] = readable(dark ? mix(light, 58) : mix(deep, 60), under, 3, far);
    vars["--line"] = dark ? mix("#ffffff", 80) : mix(deep, 82);
    // the grade colors keep their hue but must be readable on a colored card too
    for (const [name, hex] of Object.entries(dark ? GRADES_DARK : GRADES_LIGHT)) vars[name] = readable(hex, [card], 4.5, far);
  }
  // the accent as text and icons: darker or lighter than on a button when the background needs it
  if (look.accent) {
    const raw = averageHex(look.accent);
    vars["--accent-ink"] = vars["--card"]
      ? readable(raw, [vars["--bg"], vars["--surface"], vars["--card"], mixHex(vars["--bg"], raw, 0.16)], 4.5, mode === "dark" ? "#ffffff" : "#0b0d12")
      : `color-mix(in srgb, ${raw} 45%, var(--ink))`;
  } else if (look.base) vars["--accent-ink"] = "var(--ink)";
  if (look.accent) {
    const a = rgbaCss({ ...look.accent.stops[0].c, a: 1 });
    vars["--accent"] = a;
    vars["--accent-fill"] = fillCss(look.accent);
    vars["--accent-soft"] = `color-mix(in srgb, ${a} 16%, var(--bg))`;
    const avg = averageHex(look.accent);
    vars["--on-accent"] = contrast("#ffffff", avg) >= 4.5 || contrast("#ffffff", avg) >= contrast("#12161f", avg) ? "#ffffff" : "#12161f";
  }
  if (look.accent || look.base) {
    vars["--rule"] = "color-mix(in srgb, var(--accent) 14%, var(--card))";
    vars["--margin"] = "color-mix(in srgb, var(--accent) 45%, var(--card))";
  }
  return { vars, mode };
}

export const LOOK_VAR_NAMES = [
  "--bg", "--bg-fill", "--surface", "--card", "--ink", "--muted", "--faint", "--line", "--rule", "--margin",
  "--again", "--hard", "--good", "--easy",
  "--accent", "--accent-ink", "--accent-fill", "--accent-soft", "--on-accent",
];
