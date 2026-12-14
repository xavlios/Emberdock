import { invoke } from "@tauri-apps/api/core";

export interface User {
  id: string;
  email: string;
  role: string;
  email_verified: boolean;
  totp_enabled: boolean;
}

export interface Game {
  app_id: string;
  name: string;
  developer: string;
  tags: string[];
  description: string;
  size: number | null;
  installed_build: string | null;
  playtime_seconds: number;
}

export interface Progress {
  app_id: string;
  done: number;
  total: number;
}

/** Every call goes through our Rust commands; the page itself has no network or disk access. */
export const api = {
  session: () => invoke<User | null>("session"),
  login: (email: string, password: string, totpCode?: string) =>
    invoke<User>("login", { email, password, totpCode: totpCode ?? null }),
  logout: () => invoke<void>("logout"),
  library: () => invoke<Game[]>("library"),
  install: (appId: string) => invoke<string>("install", { appId }),
  cancelInstall: (appId: string) => invoke<void>("cancel_install", { appId }),
  uninstall: (appId: string) => invoke<void>("uninstall", { appId }),
  launch: (appId: string) => invoke<void>("launch", { appId }),
  openStore: (path: string) => invoke<void>("open_store", { path }),
};

export const errorText = (e: unknown) =>
  typeof e === "string" ? e : e instanceof Error ? e.message : "Something went wrong.";

export const formatSize = (bytes: number | null) =>
  bytes === null
    ? "—"
    : bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
      : `${Math.ceil(bytes / 1024 ** 2)} MB`;

export const formatPlaytime = (s: number) =>
  s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;

const TILE = ["#1F4D4A", "#5A3A22", "#3B2A5C", "#22384F", "#4D2230", "#2A4D2A", "#4A4A22"];
export const tileColor = (id: string) =>
  TILE[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % TILE.length];
