import { LOOK_VAR_NAMES, lookVars, sanitizeLook, type Look } from "@kaytadan/core";

const KEY = "kaytadan-look";

export function loadLook(): Look {
  try {
    return sanitizeLook(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return sanitizeLook(null);
  }
}

export function applyLook(look: Look) {
  const root = document.documentElement;
  root.dataset.style = look.style;
  for (const name of LOOK_VAR_NAMES) root.style.removeProperty(name);
  const { vars, mode } = lookVars(look);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  if (mode) root.dataset.theme = mode;
  else delete root.dataset.theme;
  const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg || "#e8ecf2");
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    /* storage may be unavailable */
  }
}
