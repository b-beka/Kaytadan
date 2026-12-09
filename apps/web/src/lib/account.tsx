import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type Registration, type User } from "./api";

interface AccountState {
  server: "checking" | "online" | "offline";
  user: User | null;
  registration: Registration | null;
  refresh: () => Promise<void>;
  setUser: (u: User | null) => void;
}

const Ctx = createContext<AccountState | null>(null);

export function useAccount(): AccountState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAccount outside AccountProvider");
  return v;
}

/** Knows whether the own server is reachable and who is signed in. The app works fully without it. */
export function AccountProvider({ children }: { children: ReactNode }) {
  const [server, setServer] = useState<AccountState["server"]>("checking");
  const [user, setUser] = useState<User | null>(null);
  const [registration, setRegistration] = useState<Registration | null>(null);

  const refresh = useCallback(async () => {
    try {
      const st = await api<{ registration: Registration }>("/api/auth/status");
      setRegistration(st.registration);
    } catch {
      setServer("offline");
      return;
    }
    try {
      setUser((await api<{ user: User | null }>("/api/me")).user);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setUser(null);
    }
    // "online" only after the account is known, so "online + no user" really means signed out
    setServer("online");
  }, []);

  useEffect(() => {
    refresh();
    const onFocus = () => document.visibilityState === "visible" && refresh();
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [refresh]);

  return <Ctx.Provider value={{ server, user, registration, refresh, setUser }}>{children}</Ctx.Provider>;
}
