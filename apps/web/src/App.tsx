import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { Card, Deck, PracticeItem, SourceRef } from "@kaytadan/core";
import { db } from "./lib/db";
import { useUi } from "./lib/ui";
import { Study } from "./screens/Study";
import { Today } from "./screens/Today";
import { Topics } from "./screens/Topics";
import { Topic } from "./screens/Topic";
import { Course } from "./screens/Course";
import { Weak } from "./screens/Weak";
import { TestPage } from "./screens/TestPage";
import { DocPage } from "./screens/DocPage";
import { Together, TOGETHER_KEY } from "./screens/Together";
import { Me, type MePage } from "./screens/Me";
import { WordSheet } from "./components/WordSheet";
import { AddSheet, type MoreFrom } from "./components/AddSheet";
import { DeckSheet } from "./components/DeckSheet";
import { ExamSheet } from "./components/ExamSheet";
import { GroupSheet } from "./components/GroupSheet";
import { scopeDeck } from "./lib/groups";
import { SourceSheet } from "./components/Source";
import { AuthSheet, type AuthRequest } from "./components/AuthSheet";
import { EnrichSheet } from "./components/EnrichSheet";
import { applyUpdate, onPwaChange, updateReady } from "./lib/pwa";
import { useAccount } from "./lib/account";
import { api, ApiError } from "./lib/api";
import { OPEN_ROOM_EVENT, OPEN_ROOM_KEY } from "./screens/Rooms";
import { PracticeSheet, type Mode } from "./components/Practice";
import { IconCards, IconDecks, IconPeople, IconPlus, IconUser } from "./components/Icons";

type Tab = "today" | "topics" | "together" | "me";
/** What is on the screen: a section, and inside it maybe a topic, its material (at a paragraph) or weak spots, a study session or a settings page. */
interface View { tab: Tab; topic?: string; doc?: string; at?: { part: number; par: number }; weak?: true; study?: string; page?: MePage; course?: true; ticket?: number; test?: true }
/** Old names still come from installed shortcuts and reminders. */
const TAB_OF: Record<string, Tab> = { study: "today", decks: "topics", stats: "together", today: "today", topics: "topics", together: "together", me: "me" };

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
  const [view, setView] = useState<View>(() => (history.state?.view as View | undefined) ?? { tab: "today" });
  const { tab } = view;
  const viewRef = useRef(view);
  viewRef.current = view;
  // inner pages are entries of the browser history, so the phone's "back" returns to the previous page
  const show = (v: View, how: "push" | "replace") => {
    const depth = (history.state?.depth ?? 0) + (how === "push" ? 1 : 0);
    if (how === "push") history.pushState({ view: v, depth }, "", "/");
    else history.replaceState({ view: v, depth }, "", "/");
    setView(v);
  };
  const setTab = (t: Tab) => show({ tab: t }, "replace");
  const openPage = (v: View) => show(v, "push");
  const back = () => {
    if (history.state?.depth > 0) history.back();
    else show((view.study || view.doc || view.weak || view.course || view.test) && view.topic ? { tab: "topics", topic: view.topic } : { tab: view.tab }, "replace");
  };
  useEffect(() => {
    const on = (e: PopStateEvent) => {
      // "back" with a panel open closes the panel and stays on the page
      const panel = [...document.querySelectorAll<HTMLElement>(".sheet.open")].at(-1);
      if (panel) {
        history.pushState({ view: viewRef.current, depth: (e.state?.depth ?? 0) + 1 }, "", "/");
        panel.querySelector<HTMLElement>('.sheet-head [aria-label="Закрыть"]')?.click();
        return;
      }
      setView((e.state?.view as View | undefined) ?? { tab: "today" });
    };
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const [deckId, setDeckIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(DECK_KEY);
    } catch {
      return null;
    }
  });
  const [wordSheet, setWordSheet] = useState<{ card?: Card; word?: string } | null>(null);
  const [add, setAdd] = useState<{ topicId?: string; text?: string; from?: MoreFrom } | null>(null);
  const [source, setSource] = useState<Card | null>(null);
  const [deckSheet, setDeckSheet] = useState<{ deck?: Deck } | null>(null);
  const [groupSheet, setGroupSheet] = useState<{ name?: string } | null>(null);
  const [examDeck, setExamDeck] = useState<Deck | null>(null);
  const [auth, setAuth] = useState<AuthRequest | null>(null);
  const [enrichOpen, setEnrichOpen] = useState(false);
  const [practice, setPractice] = useState<{ mode: Mode | null; items?: PracticeItem[] } | null>(null);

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
      setTab("together");
      sessionStorage.setItem(TOGETHER_KEY, "rooms");
    }
    if (friend) {
      // handled once the account is known: right away if signed in, after signing in otherwise
      sessionStorage.setItem(FRIEND_KEY, friend);
      setTab("together");
      sessionStorage.setItem(TOGETHER_KEY, "friends");
    }
    if (invite) {
      setAuth({ mode: "register", invite });
      setTab("me");
    } else if (reset) {
      setAuth({ mode: "reset", token: reset });
      setTab("me");
    }
    const t = TAB_OF[q.get("tab") ?? ""];
    if (t) setTab(t);
    if (q.get("action") === "add") setWordSheet({});
    if (location.pathname === "/share") {
      // a word becomes a card; a longer text goes to "Добавить материал"
      const shared = (q.get("text") || q.get("title") || "").trim();
      if (shared.length > 60 || shared.split(" ").length > 6 || shared.split("\n").length > 2) setAdd({ text: shared });
      else setWordSheet({ word: sharedWord(shared) });
    }
    if (invite || reset || friend || room || q.size || location.pathname !== "/") history.replaceState(history.state, "", "/");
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
        sessionStorage.setItem(TOGETHER_KEY, "rooms");
        setTab("together");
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
  const openTopic = (id: string) => {
    pickDeck(id);
    openPage({ tab: "topics", topic: id });
  };
  const study = (scope: string) => {
    if (scopeDeck(scope)) pickDeck(scope);
    openPage({ ...view, study: scope });
  };
  /** new cards were saved: show the topic they are in */
  const added = (id: string) => {
    setAdd(null);
    pickDeck(id);
    if (!(view.topic === id && !view.study)) openPage({ tab: "topics", topic: id });
  };
  const openDoc = (topic: string, doc: string, at?: SourceRef) => {
    setSource(null);
    setWordSheet(null);
    openPage({ tab: "topics", topic, doc, ...(at ? { at: { part: at.part, par: at.par } } : {}) });
  };
  const openTest = () => openPage({ ...view, test: true });
  const login = () => setAuth({ mode: "login" });

  const tabs: [Tab, string, typeof IconCards][] = [["today", "Сегодня", IconCards], ["topics", "Темы", IconDecks]];
  const tabs2: [Tab, string, typeof IconCards][] = [["together", "Вместе", IconPeople], ["me", "Я", IconUser]];
  const tabBtn = ([t, label, Icon]: [Tab, string, typeof IconCards]) => (
    <button key={t} className="tab" aria-current={tab === t ? "page" : undefined} onClick={() => go(t)}>
      <Icon width={24} height={24} />
      {label}
    </button>
  );

  return (
    <div className="shell">
      <main className="screen" key={`${tab}:${view.topic ?? ""}:${view.doc ?? ""}:${view.weak ? "weak" : ""}:${view.study ? "study" : ""}:${view.page ?? ""}:${view.course ? "course" : ""}:${view.test ? "test" : ""}`}>
        {view.test ? (
          allDecks && <TestPage decks={decks} defaultDeckId={current?.id} topicId={view.topic} onBack={back} onLogin={login} />
        ) : view.study ? (
          allDecks && (
            <Study
              scope={view.study}
              decks={decks}
              onScope={(scope) => { if (scopeDeck(scope)) pickDeck(scope); show({ ...view, study: scope }, "replace"); }}
              onBack={back}
              onEdit={(card) => setWordSheet({ card })}
              onAdd={() => setAdd({ topicId: view.study && scopeDeck(view.study) })}
              onPractice={(mode) => setPractice({ mode: mode ?? null })}
              onSource={setSource}
            />
          )
        ) : tab === "today" ? (
          <Today
            onStudy={study}
            onTopic={openTopic}
            onAdd={() => setAdd({})}
            onTopics={() => go("topics")}
            onTest={openTest}
            onPractice={(items) => setPractice({ mode: null, items })}
            onStats={() => openPage({ tab: "me", page: "stats" })}
          />
        ) : tab === "topics" ? (
          view.topic && view.doc ? (
            <DocPage
              docId={view.doc}
              at={view.at}
              onBack={back}
              onMake={(doc, part, kind) => setAdd({ topicId: doc.deckId, from: { doc, part, kind } })}
              onLogin={login}
            />
          ) : view.topic && view.course ? (
            <Course
              deckId={view.topic}
              ticket={view.ticket}
              onTicket={(ticket, how) => show({ tab: "topics", topic: view.topic, course: true, ticket }, how)}
              onBack={back}
              onStudy={() => study(view.topic!)}
            />
          ) : view.topic && view.weak ? (
            <Weak
              deckId={view.topic}
              onBack={back}
              onPractice={(items) => setPractice({ mode: null, items })}
              onEditCard={(card) => setWordSheet({ card })}
              onOpenPlace={(ref) => openDoc(view.topic!, ref.doc, ref)}
            />
          ) : view.topic ? (
            <Topic
              deckId={view.topic}
              onBack={back}
              onStudy={() => study(view.topic!)}
              onTest={openTest}
              onPractice={() => setPractice({ mode: null })}
              onAdd={() => setAdd({ topicId: view.topic })}
              onEditTopic={(deck) => setDeckSheet({ deck })}
              onEditCard={(card) => setWordSheet({ card })}
              onOpenDoc={(id) => openDoc(view.topic!, id)}
              onExam={setExamDeck}
              onWeak={() => openPage({ tab: "topics", topic: view.topic, weak: true })}
              onCourse={() => openPage({ tab: "topics", topic: view.topic, course: true })}
            />
          ) : (
            <Topics
              onOpen={(d) => openTopic(d.id)}
              onStudy={study}
              onNewDeck={() => setDeckSheet({})}
              onGroup={(name) => setGroupSheet({ name })}
              onEditDeck={(deck) => setDeckSheet({ deck })}
              onAdd={() => setAdd({})}
              onEnrich={() => setEnrichOpen(true)}
            />
          )
        ) : tab === "together" ? (
          <Together onLogin={login} onStudy={study} />
        ) : (
          <Me page={view.page} onPage={(page) => openPage({ tab: "me", page })} onBack={back} onAuth={(mode) => setAuth({ mode })} onEditCard={(card) => setWordSheet({ card })} onPractice={(items) => setPractice({ mode: null, items })} />
        )}
      </main>

      <nav className="tabs" aria-label="Разделы">
        <span className="tab-brand" aria-hidden="true">Kaytadan</span>
        {tabs.map(tabBtn)}
        <button className="fab" aria-label="Добавить материал" onClick={() => setAdd({ topicId: view.topic })}>
          <IconPlus width={24} height={24} />
          <span className="fab-label" aria-hidden="true">Добавить</span>
        </button>
        {tabs2.map(tabBtn)}
      </nav>

      <WordSheet open={!!wordSheet} card={wordSheet?.card} initialWord={wordSheet?.word} decks={decks} defaultDeckId={current?.id} onClose={() => setWordSheet(null)} onSource={setSource} />
      <AddSheet
        open={!!add}
        decks={decks}
        topicId={add?.topicId}
        from={add?.from}
        initialText={add?.text}
        onClose={() => setAdd(null)}
        onDone={added}
        onManual={() => { setAdd(null); if (decks.length) setWordSheet({}); else setDeckSheet({}); }}
        onLogin={() => { setAdd(null); login(); }}
      />
      <SourceSheet card={source ?? undefined} onClose={() => setSource(null)} onOpen={(topic, ref) => openDoc(topic, ref.doc, ref)} />
      <AuthSheet request={auth} onClose={() => setAuth(null)} />
      <EnrichSheet open={enrichOpen} onClose={() => setEnrichOpen(false)} />
      <PracticeSheet open={!!practice} decks={decks} defaultDeckId={current?.id} startMode={practice?.mode} startItems={practice?.items} onClose={() => setPractice(null)} onTest={() => { setPractice(null); openTest(); }} />
      <DeckSheet open={!!deckSheet} deck={deckSheet?.deck} onClose={() => setDeckSheet(null)} onCreated={openTopic} />
      <GroupSheet open={!!groupSheet} name={groupSheet?.name} decks={decks} onClose={() => setGroupSheet(null)} />
      <ExamSheet deck={examDeck ?? undefined} onClose={() => setExamDeck(null)} />
    </div>
  );
}
