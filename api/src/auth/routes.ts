import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { z } from "zod";
import { schema, type Db } from "../db/index.js";
import type { Env } from "../env.js";
import type { Mailer } from "../mailer.js";
import { decrypt, encrypt, hashToken, newToken } from "./crypto.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { requireAuth, SESSION_COOKIE } from "./plugin.js";
import { checkTotp, newTotpSecret, totpUri } from "./totp.js";

const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = { web: 30 * DAY, device: 90 * DAY };
const VERIFY_TTL = DAY;
const RESET_TTL = 30 * 60 * 1000;
// Stricter than the global limit: slows down password guessing.
const AUTH_LIMIT = { rateLimit: { max: 10, timeWindow: "1 minute" } };

const Email = z
  .email()
  .max(254)
  .transform((e) => e.trim().toLowerCase());
const Password = z.string().min(12, "at least 12 characters").max(256);
const User = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(schema.userRole.enumValues),
  email_verified: z.boolean(),
  totp_enabled: z.boolean(),
});

export function authRoutes(env: Env, db: Db, mailer: Mailer) {
  const totpKey = Buffer.from(env.TOTP_ENCRYPTION_KEY, "base64");
  const fail = (
    reply: FastifyReply,
    req: FastifyRequest,
    status: number,
    code: string,
    message: string,
  ) => reply.status(status).send({ error: { code, message, request_id: req.id } });

  async function issueEmailToken(userId: string, purpose: "verify_email" | "reset_password") {
    const token = newToken();
    const ttl = purpose === "verify_email" ? VERIFY_TTL : RESET_TTL;
    await db.insert(schema.authTokens).values({
      tokenHash: hashToken(token),
      userId,
      purpose,
      expiresAt: new Date(Date.now() + ttl),
    });
    return token;
  }

  /** Marks the token used and returns its user, or null if unknown, expired or already used. Race-safe. */
  async function consumeEmailToken(token: string, purpose: "verify_email" | "reset_password") {
    const [row] = await db
      .update(schema.authTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(schema.authTokens.tokenHash, hashToken(token)),
          eq(schema.authTokens.purpose, purpose),
          isNull(schema.authTokens.usedAt),
          gt(schema.authTokens.expiresAt, new Date()),
        ),
      )
      .returning({ userId: schema.authTokens.userId });
    return row?.userId ?? null;
  }

  return async (app: FastifyInstance) => {
    const r = app.withTypeProvider<ZodTypeProvider>();

    r.post(
      "/auth/signup",
      { config: AUTH_LIMIT, schema: { body: z.object({ email: Email, password: Password }) } },
      async (req, reply) => {
        const { email, password } = req.body;
        const passwordHash = await hashPassword(password);
        const [user] = await db
          .insert(schema.users)
          .values({ email, passwordHash })
          .onConflictDoNothing()
          .returning({ id: schema.users.id });
        if (user) {
          const token = await issueEmailToken(user.id, "verify_email");
          await mailer.send(
            email,
            "Confirm your Emberdock email",
            `Confirm your email: ${env.APP_URL}/verify-email?token=${token}\n\nThis link expires in 24 hours.`,
          );
        } else {
          // Same response either way, so signup can't be used to find out who has an account.
          await mailer.send(
            email,
            "You already have an Emberdock account",
            `Someone tried to sign up with this email. If it was you, log in or reset your password: ${env.APP_URL}/reset-password`,
          );
        }
        return reply.status(202).send({ status: "check_email" });
      },
    );

    r.post(
      "/auth/login",
      {
        config: AUTH_LIMIT,
        schema: {
          body: z.object({
            email: Email,
            password: z.string().max(256),
            totp_code: z
              .string()
              .regex(/^\d{6}$/)
              .optional(),
            client: z.enum(["web", "device"]).default("web"),
          }),
        },
      },
      async (req, reply) => {
        const { email, password, totp_code, client } = req.body;
        const [user] = await db
          .select()
          .from(schema.users)
          .where(sql`lower(${schema.users.email}) = ${email}`)
          .limit(1);
        if (!(await verifyPassword(user?.passwordHash, password)) || !user) {
          return fail(reply, req, 401, "invalid_credentials", "Wrong email or password.");
        }
        if (user.totpSecret) {
          if (!totp_code) return fail(reply, req, 401, "totp_required", "Enter your 2FA code.");
          if (!checkTotp(decrypt(user.totpSecret, totpKey), totp_code)) {
            return fail(reply, req, 401, "invalid_totp", "That 2FA code isn't right.");
          }
        }
        const token = newToken();
        const expiresAt = new Date(Date.now() + SESSION_TTL[client]);
        await db.insert(schema.sessions).values({
          tokenHash: hashToken(token),
          userId: user.id,
          kind: client,
          expiresAt,
          ip: req.ip,
          userAgent: req.headers["user-agent"]?.slice(0, 512),
        });
        const body = {
          user: {
            id: user.id,
            email: user.email,
            role: user.role,
            email_verified: user.emailVerifiedAt !== null,
            totp_enabled: user.totpSecret !== null,
          },
        };
        if (client === "device") return { ...body, token, expires_at: expiresAt.toISOString() };
        void reply.setCookie(SESSION_COOKIE, token, {
          httpOnly: true,
          secure: env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          expires: expiresAt,
        });
        return body;
      },
    );

    r.post("/auth/logout", { preHandler: requireAuth }, async (req, reply) => {
      await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, req.auth!.tokenHash));
      void reply.clearCookie(SESSION_COOKIE, { path: "/" });
      return reply.status(204).send();
    });

    r.get("/me", { preHandler: requireAuth, schema: { response: { 200: User } } }, async (req) => {
      const a = req.auth!;
      return {
        id: a.userId,
        email: a.email,
        role: a.role,
        email_verified: a.emailVerified,
        totp_enabled: a.totpEnabled,
      };
    });

    r.post(
      "/auth/verify-email",
      { config: AUTH_LIMIT, schema: { body: z.object({ token: z.string().max(100) }) } },
      async (req, reply) => {
        const userId = await consumeEmailToken(req.body.token, "verify_email");
        if (!userId)
          return fail(reply, req, 400, "invalid_token", "This link is invalid or has expired.");
        await db
          .update(schema.users)
          .set({ emailVerifiedAt: new Date() })
          .where(eq(schema.users.id, userId));
        return { status: "verified" };
      },
    );

    r.post(
      "/auth/password-reset/request",
      { config: AUTH_LIMIT, schema: { body: z.object({ email: Email }) } },
      async (req, reply) => {
        const [user] = await db
          .select({ id: schema.users.id, email: schema.users.email })
          .from(schema.users)
          .where(sql`lower(${schema.users.email}) = ${req.body.email}`)
          .limit(1);
        if (user) {
          const token = await issueEmailToken(user.id, "reset_password");
          await mailer.send(
            user.email,
            "Reset your Emberdock password",
            `Reset your password: ${env.APP_URL}/reset-password?token=${token}\n\nThis link expires in 30 minutes. If you didn't ask for this, ignore this email.`,
          );
        }
        // Same answer whether or not the account exists.
        return reply.status(202).send({ status: "check_email" });
      },
    );

    r.post(
      "/auth/password-reset/confirm",
      {
        config: AUTH_LIMIT,
        schema: { body: z.object({ token: z.string().max(100), password: Password }) },
      },
      async (req, reply) => {
        const userId = await consumeEmailToken(req.body.token, "reset_password");
        if (!userId)
          return fail(reply, req, 400, "invalid_token", "This link is invalid or has expired.");
        const passwordHash = await hashPassword(req.body.password);
        await db.transaction(async (tx) => {
          await tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, userId));
          // Log out everywhere: whoever knew the old password loses access.
          await tx.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
        });
        return { status: "password_changed" };
      },
    );

    r.post("/auth/2fa/setup", { preHandler: requireAuth }, async (req, reply) => {
      if (req.auth!.totpEnabled)
        return fail(reply, req, 409, "totp_already_enabled", "2FA is already on.");
      const secret = newTotpSecret();
      await db
        .update(schema.users)
        .set({ totpPendingSecret: encrypt(secret, totpKey) })
        .where(eq(schema.users.id, req.auth!.userId));
      return { secret, otpauth_url: totpUri(secret, req.auth!.email) };
    });

    r.post(
      "/auth/2fa/enable",
      {
        preHandler: requireAuth,
        config: AUTH_LIMIT,
        schema: { body: z.object({ code: z.string().regex(/^\d{6}$/) }) },
      },
      async (req, reply) => {
        const [user] = await db
          .select({ pending: schema.users.totpPendingSecret })
          .from(schema.users)
          .where(eq(schema.users.id, req.auth!.userId));
        if (!user?.pending)
          return fail(reply, req, 400, "totp_not_started", "Start 2FA setup first.");
        if (!checkTotp(decrypt(user.pending, totpKey), req.body.code)) {
          return fail(reply, req, 400, "invalid_totp", "That 2FA code isn't right.");
        }
        await db
          .update(schema.users)
          .set({ totpSecret: user.pending, totpPendingSecret: null })
          .where(eq(schema.users.id, req.auth!.userId));
        return { status: "totp_enabled" };
      },
    );
  };
}
