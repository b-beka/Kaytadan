import { useEffect, useState } from "react";
import { Friends } from "./Friends";
import { OPEN_ROOM_EVENT, Rooms } from "./Rooms";

type View = "friends" | "rooms";
export const TOGETHER_KEY = "kaytadan-together";

/** Friends and their rating, or rooms with shared topics and a chat. */
export function Together({ onLogin, onStudy }: { onLogin: () => void; onStudy: (deckId: string) => void }) {
  const read = (): View => (sessionStorage.getItem(TOGETHER_KEY) === "rooms" ? "rooms" : "friends");
  const [view, setView] = useState<View>(read);
  // a room link switches here while the tab is already open
  useEffect(() => {
    const on = () => setView(read());
    window.addEventListener(OPEN_ROOM_EVENT, on);
    return () => window.removeEventListener(OPEN_ROOM_EVENT, on);
  }, []);
  const pick = (v: View) => {
    setView(v);
    sessionStorage.setItem(TOGETHER_KEY, v);
  };
  return (
    <>
      <div className="scr-head"><h2>Вместе</h2></div>
      <div className="seg" role="group" aria-label="Раздел" style={{ ["--n" as string]: 2, marginBottom: 14 }}>
        <button aria-pressed={view === "friends"} onClick={() => pick("friends")}>Друзья</button>
        <button aria-pressed={view === "rooms"} onClick={() => pick("rooms")}>Комнаты</button>
      </div>
      {view === "friends" ? <Friends onLogin={onLogin} /> : <Rooms onLogin={onLogin} onStudy={onStudy} />}
    </>
  );
}
