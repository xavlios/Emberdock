import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "../src/app.js";
import { schema } from "../src/db/index.js";
import { loadEnv } from "../src/env.js";
import type { Storage } from "../src/storage.js";

export const ORIGIN = "https://store.emberdock.test";
export type ErrorResponse = { error: { code: string; message: string; request_id: string } };

/** A fresh app on its own in-memory Postgres, with real migrations, and an inbox instead of SMTP. */
export async function testApp(
  overrides: Record<string, string> = {},
  opts: { storage?: Storage } = {},
) {
  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  const env = loadEnv({
    NODE_ENV: "test",
    DATABASE_URL: "postgres://unused@localhost/test",
    CORS_ORIGINS: ORIGIN,
    APP_URL: ORIGIN,
    TOTP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    MANIFEST_SIGNING_KEY: generateKeyPairSync("ed25519")
      .privateKey.export({ format: "der", type: "pkcs8" })
      .toString("base64"),
    ...overrides,
  });
  const inbox: { to: string; subject: string; text: string }[] = [];
  const storage = memoryStorage();
  const app = await buildApp({
    env,
    db,
    storage: opts.storage ?? storage,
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
  const setRole = (email: string, role: "player" | "developer" | "admin") =>
    db.update(schema.users).set({ role }).where(eq(schema.users.email, email));
  return { app, db, env, inbox, storage, close, tokenFromEmail, setRole };
}

/** Stand-in for R2: keeps objects in memory and enforces the signed checksum like R2 does. */
export function memoryStorage() {
  const objects = new Map<string, Buffer>();
  const pending = new Map<string, { checksum: string; size: number }>();
  return {
    objects,
    async uploadUrl(key: string, sha256Hex: string, size: number) {
      const checksum = Buffer.from(sha256Hex, "hex").toString("base64");
      pending.set(key, { checksum, size });
      return { url: `memory://${key}`, headers: { "x-amz-checksum-sha256": checksum } };
    },
    async downloadUrl(key: string) {
      return { url: `memory://${key}`, headers: {} };
    },
    async exists(key: string) {
      return objects.has(key);
    },
    /** What PUT-ing to an upload URL does. Throws like R2 would on a checksum or size mismatch. */
    put(url: string, headers: Record<string, string>, body: Buffer) {
      const key = url.replace("memory://", "");
      const want = pending.get(key);
      const got = createHash("sha256").update(body).digest("base64");
      if (
        !want ||
        headers["x-amz-checksum-sha256"] !== want.checksum ||
        got !== want.checksum ||
        body.length !== want.size
      ) {
        throw new Error(`upload rejected for ${key}`);
      }
      objects.set(key, body);
    },
  };
}
