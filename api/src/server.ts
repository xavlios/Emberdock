import { migrate } from "drizzle-orm/node-postgres/migrator";
import { buildApp } from "./app.js";
import { createDb } from "./db/index.js";
import { loadEnv } from "./env.js";

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
await migrate(db as Parameters<typeof migrate>[0], {
  migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
});

const app = await buildApp({ env, db });
await app.listen({ host: env.HOST, port: env.PORT });
