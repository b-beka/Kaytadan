export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const RETRY_MS = [300, 900, 2000];

/**
 * fetch to the own server. The site's host (Vercel) now and then fails to look up the server's address and answers 502
 * with "X-Vercel-Error: DNS_HOSTNAME_…". Such a request never reached the server, so any method is safe to send again;
 * other errors are not repeated.
 */
export async function serverFetch(path: string, init: RequestInit): Promise<Response> {
  for (let i = 0; ; i++) {
    const res = await fetch(path, init);
    const lost = res.status === 502 && (res.headers.get("x-vercel-error") ?? "").startsWith("DNS_HOSTNAME");
    const wait = RETRY_MS[i];
    if (!lost || wait === undefined) return res;
    await new Promise((r) => setTimeout(r, wait));
  }
}

/** Calls the own server's API (same origin). Status 0 means the server could not be reached. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await serverFetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      credentials: "same-origin",
      headers: init.body === undefined ? {} : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, "Сервер недоступен");
  }
  const isJson = (res.headers.get("content-type") ?? "").includes("application/json");
  const data = isJson ? await res.json().catch(() => ({})) : {};
  if (!isJson) throw new ApiError(0, "Сервер недоступен");
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Ошибка ${res.status}`);
  return data as T;
}

export interface User {
  id: string;
  login: string;
  isAdmin: boolean;
  createdAt: number;
}
export type Registration = "first" | "invite" | "open";
