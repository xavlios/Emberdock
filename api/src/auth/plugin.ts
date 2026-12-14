import cookie from "@fastify/cookie";
import fp from "fastify-plugin";
import { and, eq, gt } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { schema, type Db } from "../db/index.js";
import type { Env } from "../env.js";
import { hashToken } from "./crypto.js";

export const SESSION_COOKIE = "edk_session";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export type Role = (typeof schema.userRole.enumValues)[number];
export interface AuthInfo {
  userId: string;
  email: string;
  role: Role;
  emailVerified: boolean;
  totpEnabled: boolean;
  sessionKind: "web" | "device";
  tokenHash: string;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthInfo | null;
  }
}

export const authPlugin = fp(async (app: FastifyInstance, { env, db }: { env: Env; db: Db }) => {
  await app.register(cookie);
  app.decorateRequest("auth", null);

  const allowedOrigins = new Set([...env.CORS_ORIGINS, new URL(env.APP_URL).origin]);

  app.addHook("onRequest", async (req, reply) => {
    const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    const cookieToken = req.cookies[SESSION_COOKIE];

    // CSRF: browsers attach cookies to cross-site requests; Bearer tokens they never send on their own.
    // So any state-changing request without a Bearer token must come from one of our own origins.
    if (!bearer && !SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      const badOrigin = origin !== undefined && !allowedOrigins.has(origin);
      const cookieWithoutOrigin = origin === undefined && cookieToken !== undefined;
      if (badOrigin || cookieWithoutOrigin) {
        return reply.status(403).send({
          error: {
            code: "csrf_failed",
            message: "Request origin not allowed.",
            request_id: req.id,
          },
        });
      }
    }

    const token = bearer ?? cookieToken;
    if (!token) return;
    const tokenHash = hashToken(token);
    const [row] = await db
      .select({ session: schema.sessions, user: schema.users })
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
      .where(
        and(eq(schema.sessions.tokenHash, tokenHash), gt(schema.sessions.expiresAt, new Date())),
      )
      .limit(1);
    // A cookie session can't be replayed as a Bearer token (and vice versa).
    if (!row || (bearer ? row.session.kind !== "device" : row.session.kind !== "web")) return;
    req.auth = {
      userId: row.user.id,
      email: row.user.email,
      role: row.user.role,
      emailVerified: row.user.emailVerifiedAt !== null,
      totpEnabled: row.user.totpSecret !== null,
      sessionKind: row.session.kind,
      tokenHash,
    };
  });
});

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  if (!req.auth) {
    return reply.status(401).send({
      error: { code: "unauthorized", message: "Log in first.", request_id: req.id },
    });
  }
}

/** Role gate. Developer and admin accounts must also have 2FA turned on. */
export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.auth) return requireAuth(req, reply);
    if (!roles.includes(req.auth.role)) {
      return reply.status(403).send({
        error: { code: "forbidden", message: "You don't have access to this.", request_id: req.id },
      });
    }
    if (req.auth.role !== "player" && !req.auth.totpEnabled) {
      return reply.status(403).send({
        error: {
          code: "totp_required",
          message: "Turn on two-factor authentication first.",
          request_id: req.id,
        },
      });
    }
  };
}
