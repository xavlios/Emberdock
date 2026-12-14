// The API runs on its own origin (api.emberdock.example in production, localhost:3000 in dev).
// It's same-site with the store, so the session cookie rides along with `credentials: "include"`.
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";

export interface StoreApp {
  app_id: string;
  name: string;
  developer: string;
  tags: string[];
  description: string;
  size: number | null;
}

export interface ApiError {
  error: { code: string; message: string; request_id: string };
}

/** Server-side fetch of public store data (no cookies, never cached across users). */
export async function getPublic<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_URL}${path}`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${path} failed: ${res.status}`);
  return (await res.json()) as T;
}

/** Browser-side call with the session cookie. Returns the JSON body or throws with the API's message. */
export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "include" };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${API_URL}${path}`, init);
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => null)) as T | ApiError | null;
  if (!res.ok)
    throw new Error((json as ApiError | null)?.error.message ?? `Request failed (${res.status})`);
  return json as T;
}

export const formatSize = (bytes: number | null) =>
  bytes === null
    ? "—"
    : bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
      : `${Math.ceil(bytes / 1024 ** 2)} MB`;

/** Stable tile colour per game until real artwork exists (Phase 4). */
const TILE = ["#1F4D4A", "#5A3A22", "#3B2A5C", "#22384F", "#4D2230", "#2A4D2A", "#4A4A22"];
export const tileColor = (id: string) =>
  TILE[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % TILE.length];
