import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const file = () =>
  join(
    process.platform === "win32"
      ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"))
      : (process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config")),
    "emberdock",
    "credentials.json",
  );

export interface Credentials {
  api_url: string;
  token: string;
  email: string;
}

export async function loadCredentials(): Promise<Credentials | null> {
  try {
    return JSON.parse(await readFile(file(), "utf8")) as Credentials;
  } catch {
    return null;
  }
}

export async function saveCredentials(c: Credentials) {
  await mkdir(dirname(file()), { recursive: true, mode: 0o700 });
  await writeFile(file(), JSON.stringify(c, null, 2), { mode: 0o600 });
  await chmod(file(), 0o600); // writeFile's mode only applies to new files
  return file();
}

export const clearCredentials = () => rm(file(), { force: true });
