import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "../src/app.js";
import { schema } from "../src/db/index.js";
import { loadEnv } from "../src/env.js";

export const ORIGIN = "https://store.emberdock.test";
export type ErrorResponse = { error: { code: string; message: string; request_id: string } };

/** A fresh app on its own in-memory Postgres, with real migrations, and an inbox instead of SMTP. */
export async function testApp(overrides: Record<string, string> = {}) {
  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  const env = loadEnv({
    NODE_ENV: "test",
    DATABASE_URL: "postgres://unused@localhost/test",
    CORS_ORIGINS: ORIGIN,
    APP_URL: ORIGIN,
    TOTP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    ...overrides,
  });
  const inbox: { to: string; subject: string; text: string }[] = [];
  const app = await buildApp({
    env,
    db,
    mailer: { send: async (to, subject, text) => void inbox.push({ to, subject, text }) },
  });
  const close = async () => {
    await app.close();
    await client.close();
  };
  /** Pull the ?token=... out of the newest email to `to`. */
  const tokenFromEmail = (to: string) =>
    inbox
      .filter((m) => m.to === to)
      .at(-1)
      ?.text.match(/token=([\w-]+)/)?.[1] ?? "";
  return { app, db, env, inbox, close, tokenFromEmail };
}
