export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export type Fetch = typeof fetch;

/** Thin JSON client for the Emberdock API. `fetchImpl` lets tests run against an in-process server. */
export function apiClient(baseUrl: string, token: string | undefined, fetchImpl: Fetch = fetch) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    };
    if (body !== undefined) {
      init.headers = { ...init.headers, "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const res = await fetchImpl(new URL(path, baseUrl), init);
    if (res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => ({}))) as {
      error?: { code: string; message: string; request_id?: string };
    };
    if (!res.ok) {
      const e = json.error ?? { code: "http_" + res.status, message: res.statusText };
      throw new ApiError(res.status, e.code, e.message, e.request_id);
    }
    return json as T;
  }
  return {
    get: <T>(path: string) => call<T>("GET", path),
    post: <T>(path: string, body: unknown = {}) => call<T>("POST", path, body),
    put: <T>(path: string, body: unknown) => call<T>("PUT", path, body),
  };
}

export type Api = ReturnType<typeof apiClient>;
