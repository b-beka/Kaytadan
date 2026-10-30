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

export const PALETTES: { name: string; accent: Fill | null; base: Fill | null }[] = [
  { name: "Чернила (по умолчанию)", accent: null, base: null },
  { name: "Графит", accent: solid("#2b2d31"), base: solid("#f2f2f0") },
  { name: "Лес", accent: solid("#2f5d50"), base: solid("#f3f5f2") },
  { name: "Бордо", accent: solid("#7a2e3a"), base: solid("#f6f3f2") },
  { name: "Морской", accent: solid("#1f4e79"), base: solid("#f3f5f8") },
  { name: "Бумага", accent: solid("#3a3631"), base: solid("#f1efea") },
  { name: "Ночь", accent: solid("#c9d2de"), base: solid("#111213") },
  { name: "Туман · градиент", accent: solid("#2b3a4f"), base: gradient("linear", 180, [["#e9edf2", 0], ["#f6f6f4", 100]]) },
  { name: "Сумерки · градиент", accent: solid("#d5dbe4"), base: gradient("radial", 0, [["#1d2026", 0], ["#0f1012", 100]]) },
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
    mode = dark ? "dark" : "light";
    vars["--bg"] = b;
    vars["--bg-fill"] = look.base.kind === "solid" ? b : `${fillCss(look.base)}, ${b}`;
    if (dark) {
      vars["--surface"] = `color-mix(in srgb, ${b} 94%, white)`;
      vars["--card"] = `color-mix(in srgb, ${b} 88%, white)`;
      vars["--ink"] = `color-mix(in srgb, ${b} 8%, #f2f4f8)`;
      vars["--muted"] = `color-mix(in srgb, ${b} 38%, #f2f4f8)`;
      vars["--line"] = `color-mix(in srgb, ${b} 80%, white)`;
    } else {
      vars["--surface"] = `color-mix(in srgb, ${b} 55%, white)`;
      vars["--card"] = `color-mix(in srgb, ${b} 15%, white)`;
      vars["--ink"] = `color-mix(in srgb, ${b} 10%, #12161f)`;
      vars["--muted"] = `color-mix(in srgb, ${b} 40%, #12161f)`;
      vars["--line"] = `color-mix(in srgb, ${b} 82%, #12161f)`;
    }
  }
  if (look.accent) {
    const a = rgbaCss({ ...look.accent.stops[0].c, a: 1 });
    vars["--accent"] = a;
    vars["--accent-fill"] = fillCss(look.accent);
    vars["--accent-soft"] = `color-mix(in srgb, ${a} 16%, var(--bg))`;
    vars["--on-accent"] = luminance(averageHex(look.accent)) > 0.42 ? "#12161f" : "#ffffff";
  }
  if (look.accent || look.base) vars["--rule"] = "color-mix(in srgb, var(--accent) 14%, var(--card))";
  return { vars, mode };
}

export const LOOK_VAR_NAMES = [
  "--bg", "--bg-fill", "--surface", "--card", "--ink", "--muted", "--line", "--rule",
  "--accent", "--accent-fill", "--accent-soft", "--on-accent",
];
