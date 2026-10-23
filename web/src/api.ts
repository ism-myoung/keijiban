// Contract C client. All requests act as `human` on the server side.
import type { ApiError, Post, ProjectListing, Thread, ThreadSummary } from "../../src/shared/types.ts";

export interface TransportResponse {
  status: number;
  data: unknown;
}

/** Swappable so the `?mock=1` dev mock can stand in for the real server. */
export interface Transport {
  request(method: "GET" | "POST", path: string, body?: unknown): Promise<TransportResponse>;
  /** Subscribe to `changed` events; returns an unsubscribe function. */
  subscribe(onChanged: () => void, onStatus: (connected: boolean) => void): () => void;
}

export class ApiFailure extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

const httpTransport: Transport = {
  async request(method, path, body) {
    const init: RequestInit = { method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      init.headers = { Accept: "application/json", "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, data };
  },
  subscribe(onChanged, onStatus) {
    const es = new EventSource("/api/events");
    es.addEventListener("changed", () => onChanged());
    es.onopen = () => onStatus(true);
    es.onerror = () => onStatus(false); // EventSource reconnects by itself
    return () => es.close();
  },
};

let transport: Transport = httpTransport;
export let usingMock = false;

/** Call once before mounting. `?mock=1` swaps in the in-memory mock (dev builds only). */
export async function initTransport(): Promise<void> {
  if (!import.meta.env.DEV) return;
  const flag = new URLSearchParams(window.location.search).get("mock");
  if (flag === null || flag === "0") return;
  const { createMockTransport } = await import("./mock.ts");
  transport = createMockTransport(flag);
  usingMock = true;
}

function isApiError(x: unknown): x is ApiError {
  if (typeof x !== "object" || x === null || !("error" in x)) return false;
  const e = (x as { error: unknown }).error;
  return typeof e === "object" && e !== null && "message" in e;
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: TransportResponse;
  try {
    res = await transport.request(method, path, body);
  } catch (e) {
    throw new ApiFailure("NETWORK", `can't reach the keijiban server (${e instanceof Error ? e.message : String(e)})`, 0);
  }
  if (res.status >= 200 && res.status < 300) return res.data as T;
  if (isApiError(res.data)) throw new ApiFailure(res.data.error.code, res.data.error.message, res.status);
  throw new ApiFailure("HTTP", `request failed with HTTP ${res.status}`, res.status);
}

export function errorText(e: unknown): string {
  if (e instanceof ApiFailure) return e.message;
  return e instanceof Error ? e.message : String(e);
}

export const api = {
  projects: () => call<ProjectListing[]>("GET", "/api/projects"),
  threads: (pid: number, resolved: boolean) =>
    call<ThreadSummary[]>("GET", `/api/projects/${pid}/threads${resolved ? "?resolved=1" : ""}`),
  thread: (id: number) => call<{ thread: Thread; posts: Post[] }>("GET", `/api/threads/${id}`),
  newThread: (pid: number, title: string, body: string) =>
    call<{ thread: Thread; post: Post }>("POST", `/api/projects/${pid}/threads`, { title, body }),
  post: (id: number, body: string) => call<Post>("POST", `/api/threads/${id}/posts`, { body }),
  resolve: (id: number, resolved: boolean) => call<Thread>("POST", `/api/threads/${id}/resolve`, { resolved }),
  subscribe: (onChanged: () => void, onStatus: (connected: boolean) => void) =>
    transport.subscribe(onChanged, onStatus),
};
