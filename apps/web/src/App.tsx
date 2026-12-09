import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { Card, Deck } from "@kaytadan/core";
import { db, updateDeck } from "./lib/db";
import { useUi } from "./lib/ui";
import { Study } from "./screens/Study";
import { Decks } from "./screens/Decks";
import { Stats } from "./screens/Stats";
import { Profile } from "./screens/Profile";
import { WordSheet } from "./components/WordSheet";
import { ImportSheet } from "./components/ImportSheet";
import { DeckSheet } from "./components/DeckSheet";
import { AuthSheet, type AuthRequest } from "./components/AuthSheet";
import { EnrichSheet } from "./components/EnrichSheet";
import { DocSheet } from "./components/DocSheet";
import { TestSheet } from "./components/TestSheet";
import { applyUpdate, onPwaChange, updateReady } from "./lib/pwa";
import { useAccount } from "./lib/account";
import { api, ApiError } from "./lib/api";
import { OPEN_ROOM_EVENT, OPEN_ROOM_KEY } from "./screens/Rooms";
import { PracticeSheet, type Mode } from "./components/Practice";
import { IconCards, IconChart, IconDecks, IconPlus, IconUser } from "./components/Icons";

type Tab = "study" | "decks" | "stats" | "me";

/** Text shared from another app → a candidate word: the first line, without quotes or links, kept short. */
function sharedWord(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^https?:\/\//i.test(l)) ?? "";
  return line.replace(/^["«“„'(]+|["»”'),.;:!?]+$/g, "").slice(0, 100);
}
const DECK_KEY = "kaytadan-deck";
const FRIEND_KEY = "kaytadan-friend";
const ROOM_LINK_KEY = "kaytadan-room-link";

export function App() {
  const { haptic, toast } = useUi();
  const { user, server } = useAccount();
  const [tab, setTab] = useState<Tab>("study");
  const [deckId, setDeckIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(DECK_KEY);
    } catch {
      return null;
    }
  });
  const [wordSheet, setWordSheet] = useState<{ card?: Card; word?: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deckSheet, setDeckSheet] = useState<{ deck?: Deck } | null>(null);
  const [auth, setAuth] = useState<AuthRequest | null>(null);
  const [enrichOpen, setEnrichOpen] = useState(false);
  const [docOpen, setDocOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [practice, setPractice] = useState<{ mode: Mode | null } | null>(null);

  // Links from the admin: #invite=CODE opens registration, #reset=TOKEN opens the new-password form.
  // The secret is after "#", so it never reaches the server; we also remove it from the address bar.
  // App shortcuts (?tab=…, ?action=add) and "Share → Kaytadan" (/share?text=…) arrive as normal URLs.
  useEffect(() => {
    const h = new URLSearchParams(location.hash.slice(1));
    const q = new URLSearchParams(location.search);
    const invite = h.get("invite"), reset = h.get("reset"), friend = h.get("friend"), room = h.get("room");
    if (room) {
      // joined once the account is known; signed-out people get the sign-up form with the room code
      sessionStorage.setItem(ROOM_LINK_KEY, room);
      setTab("stats");
      sessionStorage.setItem("kaytadan-stats", "rooms");
    }
    if (friend) {
      // handled once the account is known: right away if signed in, after signing in otherwise
      sessionStorage.setItem(FRIEND_KEY, friend);
      setTab("stats");
      sessionStorage.setItem("kaytadan-stats", "friends");
    }
    if (invite) {
      setAuth({ mode: "register", invite });
      setTab("me");
    } else if (reset) {
      setAuth({ mode: "reset", token: reset });
      setTab("me");
    }
    const t = q.get("tab");
    if (t === "study" || t === "decks" || t === "stats" || t === "me") setTab(t);
    if (q.get("action") === "add") setWordSheet({});
    if (location.pathname === "/share") {
      setWordSheet({ word: sharedWord(q.get("text") || q.get("title") || "") });
    }
    if (invite || reset || friend || room || q.size || location.pathname !== "/") history.replaceState(null, "", "/");
  }, []);

  // "add me as a friend" link: send the request as soon as we know who is signed in
  useEffect(() => {
    const code = sessionStorage.getItem(FRIEND_KEY);
    if (!code) return;
    // not signed in (or not known yet): the Friends screen offers to sign in, then this runs again
    if (!user) return;
    sessionStorage.removeItem(FRIEND_KEY);
    api<{ result: "sent" | "friends"; person: { login: string } }>("/api/friends/request", { body: { code } })
      .then((r) => toast(r.result === "friends" ? `Вы теперь друзья с ${r.person.login}` : `Заявка в друзья отправлена: ${r.person.login}`))
      .catch((e) => toast(e instanceof ApiError ? e.message : "Не удалось отправить заявку в друзья"));
  }, [user, toast]);

  // room link: join as soon as we know who is signed in; offer sign-up (or sign-in) otherwise
  useEffect(() => {
    const code = sessionStorage.getItem(ROOM_LINK_KEY);
    if (!code || server !== "online") return;
    if (!user) {
      setAuth((a) => a ?? { mode: "register", room: code });
      return;
    }
    sessionStorage.removeItem(ROOM_LINK_KEY);
    setAuth((a) => (a?.room ? null : a));
    api<{ id: string; name: string }>("/api/rooms/join", { body: { code } })
      .then((r) => {
        toast(`Вы в комнате «${r.name}»`);
        sessionStorage.setItem(OPEN_ROOM_KEY, r.id);
        sessionStorage.setItem("kaytadan-stats", "rooms");
        setTab("stats");
        window.dispatchEvent(new Event(OPEN_ROOM_EVENT));
      })
      .catch((e) => toast(e instanceof ApiError ? e.message : "Не удалось войти в комнату"));
  }, [user, server, toast]);

  // a new version was downloaded in the background: offer to switch to it
  useEffect(
    () =>
      onPwaChange(() => {
        if (updateReady()) toast("Доступна новая версия приложения", { label: "Обновить", run: applyUpdate }, 0);
      }),
    [toast],
  );

  const allDecks = useLiveQuery(() => db.decks.toArray(), []);
  const decks = (allDecks ?? []).filter((d) => !d.deleted && !d.archived).sort((a, b) => a.createdAt - b.createdAt);
  const current = decks.find((d) => d.id === deckId) ?? decks[0];

  const pickDeck = (id: string) => {
    setDeckIdState(id);
    try {
      localStorage.setItem(DECK_KEY, id);
    } catch {
      /* ignore */
    }
  };
  const go = (t: Tab) => {
    setTab(t);
    haptic(5);
  };

  const tabs: [Tab, string, typeof IconCards][] = [["study", "Учить", IconCards], ["decks", "Колоды", IconDecks]];
  const tabs2: [Tab, string, typeof IconCards][] = [["stats", "Прогресс", IconChart], ["me", "Настройки", IconUser]];
  const tabBtn = ([t, label, Icon]: [Tab, string, typeof IconCards]) => (
    <button key={t} className="tab" aria-current={tab === t ? "page" : undefined} onClick={() => go(t)}>
      <Icon width={24} height={24} />
      {label}
    </button>
  );

  return (
    <div className="shell">
      <main className="screen" key={tab}>
        {tab === "study" && allDecks && (
          <Study
            deck={current}
            decks={decks}
            onPickDeck={pickDeck}
            onEdit={(card) => setWordSheet({ card })}
            onAddWords={() => setWordSheet({})}
            onGoDecks={() => go("decks")}
            onPractice={(mode) => setPractice({ mode: mode ?? null })}
          />
        )}
        {tab === "decks" && (
          <Decks
            onOpen={(d) => {
              if (d.archived) updateDeck(d.id, { archived: false });
              pickDeck(d.id);
              go("study");
            }}
            onNewDeck={() => setDeckSheet({})}
            onEditDeck={(deck) => setDeckSheet({ deck })}
            onImport={() => setImportOpen(true)}
            onFromDoc={() => setDocOpen(true)}
            onTest={() => setPractice({ mode: null })}
            onEnrich={() => setEnrichOpen(true)}
          />
        )}
        {tab === "stats" && <Stats onLogin={() => setAuth({ mode: "login" })} onStudy={(id) => { pickDeck(id); setTab("study"); }} />}
        {tab === "me" && <Profile onAuth={(mode) => setAuth({ mode })} />}
      </main>

      <nav className="tabs" aria-label="Разделы">
        <span className="tab-brand" aria-hidden="true">Kaytadan</span>
        {tabs.map(tabBtn)}
        <button className="fab" aria-label="Добавить слово" onClick={() => (decks.length ? setWordSheet({}) : setDeckSheet({}))}>
          <IconPlus width={24} height={24} />
          <span className="fab-label" aria-hidden="true">Добавить слово</span>
        </button>
        {tabs2.map(tabBtn)}
      </nav>

      <WordSheet open={!!wordSheet} card={wordSheet?.card} initialWord={wordSheet?.word} decks={decks} defaultDeckId={current?.id} onClose={() => setWordSheet(null)} />
      <ImportSheet open={importOpen} decks={decks} onClose={() => setImportOpen(false)} onDone={(id) => { pickDeck(id); setTab("decks"); }} />
      <AuthSheet request={auth} onClose={() => setAuth(null)} />
      <EnrichSheet open={enrichOpen} onClose={() => setEnrichOpen(false)} />
      <DocSheet open={docOpen} decks={decks} onClose={() => setDocOpen(false)} onDone={(id) => { pickDeck(id); setTab("decks"); }} onLogin={() => { setDocOpen(false); setAuth({ mode: "login" }); }} />
      <PracticeSheet open={!!practice} decks={decks} defaultDeckId={current?.id} startMode={practice?.mode} onClose={() => setPractice(null)} onTest={() => { setPractice(null); setTestOpen(true); }} />
      <TestSheet open={testOpen} decks={decks} defaultDeckId={current?.id} onClose={() => setTestOpen(false)} onLogin={() => { setTestOpen(false); setAuth({ mode: "login" }); }} />
      <DeckSheet open={!!deckSheet} deck={deckSheet?.deck} onClose={() => setDeckSheet(null)} onCreated={pickDeck} />
    </div>
  );
}
