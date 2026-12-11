import type { CourseLang } from "@kaytadan/core";
import { setPrefs } from "../lib/db";
import { useUi } from "../lib/ui";

/** EN | RU: the language of course lessons and cards, switched at once. */
export function LangToggle() {
  const { prefs, haptic } = useUi();
  const set = (courseLang: CourseLang) => {
    setPrefs({ courseLang });
    haptic(6);
  };
  return (
    <div className="seg lang-seg" role="group" aria-label="Язык курса" style={{ ["--n" as string]: 2 }}>
      <button aria-pressed={prefs.courseLang === "en"} onClick={() => set("en")}>EN</button>
      <button aria-pressed={prefs.courseLang === "ru"} onClick={() => set("ru")}>RU</button>
    </div>
  );
}
