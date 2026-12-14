import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "@fastify/type-provider-zod";
import { sql } from "drizzle-orm";
import Fastify, { type FastifyError } from "fastify";
import { z } from "zod";
import { schema, type Db } from "./db/index.js";
import type { Env } from "./env.js";
import { authPlugin } from "./auth/plugin.js";
import { authRoutes } from "./auth/routes.js";
import { createMailer, type Mailer } from "./mailer.js";
import { developerRoutes } from "./developer/routes.js";
import { storeRoutes } from "./store/routes.js";
import { createSigner, type ManifestSigner } from "./signing.js";
import { createR2Storage, type Storage } from "./storage.js";

const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), request_id: z.string() }),
});

// Responses worth a row in the audit log: someone failing auth, poking where they shouldn't, or hammering us.
const AUDITED = { 401: "unauthorized", 403: "forbidden", 429: "rate_limited" } as const;

export interface AppDeps {
  env: Env;
  db: Db;
  mailer?: Mailer;
  storage?: Storage;
  signer?: ManifestSigner;
}

export async function buildApp({ env, db, mailer, storage, signer }: AppDeps) {
  const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    genReqId: () => `req_${randomUUID()}`,
    logger:
      env.NODE_ENV === "test"
        ? false
        : { level: env.LOG_LEVEL, redact: ["req.headers.authorization", "req.headers.cookie"] },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet);
  await app.register(cors, { origin: env.CORS_ORIGINS, credentials: true });
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      code: "rate_limited",
      message: `Too many requests. Try again in ${ctx.after}.`,
    }),
  });

  await app.register(authPlugin, { env, db });

  app.addHook("onSend", async (req, reply) => {
    void reply.header("x-request-id", req.id);
  });

  app.addHook("onResponse", async (req, reply) => {
    const event = AUDITED[reply.statusCode as keyof typeof AUDITED];
    if (!event) return;
    try {
      await db.insert(schema.auditLog).values({
        event,
        ip: req.ip,
        method: req.method,
        route: req.routeOptions.url ?? req.url,
        status: reply.statusCode,
        requestId: req.id,
      });
    } catch (err) {
      // Never fail a response because logging failed, but make sure we hear about it.
      req.log.error({ err }, "audit log write failed");
    }
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode ?? 500;
    if (err.validation) {
      return reply.status(400).send(errorBody("validation_failed", err.message, req.id));
    }
    if (status >= 500) {
      req.log.error({ err }, "unhandled error");
      // Never leak internals (stack traces, SQL) to clients.
      return reply
        .status(status)
        .send(errorBody("internal_error", "Something went wrong.", req.id));
    }
    return reply.status(status).send(errorBody(err.code || "request_failed", err.message, req.id));
  });

  // Unknown routes skip route-level hooks, so rate limit them explicitly (stops URL scanning).
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (req, reply) =>
    reply.status(404).send(errorBody("not_found", "No such route.", req.id)),
  );

  await app.register(authRoutes(env, db, mailer ?? createMailer(env, app.log)), { prefix: "/v1" });
  const store = storage ?? createR2Storage(env);
  const manifestSigner = signer ?? createSigner(env.MANIFEST_SIGNING_KEY);
  await app.register(developerRoutes(env, db, store, manifestSigner), { prefix: "/v1" });
  await app.register(storeRoutes(db, store), { prefix: "/v1" });

  app.get(
    "/health",
    {
      config: { rateLimit: false },
      schema: { response: { 200: z.object({ status: z.literal("ok") }), 503: ErrorBody } },
    },
    async (req, reply) => {
      try {
        await db.execute(sql`select 1`);
        return { status: "ok" as const };
      } catch (err) {
        req.log.error({ err }, "health check: database unreachable");
        return reply.status(503).send(errorBody("unavailable", "Database unreachable.", req.id));
      }
    },
  );

  return app;
}

function errorBody(code: string, message: string, requestId: string) {
  return { error: { code, message, request_id: requestId } };
}
