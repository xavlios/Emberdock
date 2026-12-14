import { eq } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";
import { afterAll, describe, expect, it } from "vitest";
import { requireRole } from "../src/auth/plugin.js";
import { schema } from "../src/db/index.js";
import { ORIGIN, testApp, type ErrorResponse } from "./helpers.js";

const t = await testApp();
const { app, db, inbox, tokenFromEmail } = t;
afterAll(t.close);

// A route that only developers (with 2FA) can reach, to test the role gate.
app.get("/test/dev-only", { preHandler: requireRole("developer") }, async () => ({ ok: true }));

const json = { "content-type": "application/json", origin: ORIGIN };
let ip = 0;
// Each test user gets its own IP so the strict auth rate limit doesn't leak between tests.
const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url,
    payload,
    headers: { ...json, ...headers },
    remoteAddress: `10.1.0.${ip}`,
  });

async function signupAndLogin(email: string, password = "correct horse battery") {
  ip++;
  expect((await post("/v1/auth/signup", { email, password })).statusCode).toBe(202);
  const res = await post("/v1/auth/login", { email, password });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === "edk_session")!;
  return { cookie: `edk_session=${cookie.value}`, setCookie: cookie };
}

describe("signup and login", () => {
  it("logs in with a secure, httpOnly session cookie and returns the user", async () => {
    const { cookie, setCookie } = await signupAndLogin("Ana@Example.com");
    expect(setCookie.httpOnly).toBe(true);
    expect(setCookie.sameSite).toBe("Lax");
    const me = await app.inject({ method: "GET", url: "/v1/me", headers: { cookie } });
    expect(me.json()).toMatchObject({
      email: "ana@example.com",
      role: "player",
      email_verified: false,
    });
  });

  it("stores an argon2id hash, never the password", async () => {
    await signupAndLogin("hash@example.com", "my secret password");
    const [u] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, "hash@example.com"));
    expect(u!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(u!.passwordHash).not.toContain("my secret password");
  });

  it("answers signup the same way for an existing email (no account discovery)", async () => {
    await signupAndLogin("dupe@example.com");
    const again = await post("/v1/auth/signup", {
      email: "DUPE@example.com",
      password: "another password!!",
    });
    expect(again.statusCode).toBe(202);
    expect(inbox.at(-1)?.subject).toBe("You already have an Emberdock account");
  });

  it("rejects short passwords", async () => {
    ip++;
    const res = await post("/v1/auth/signup", { email: "short@example.com", password: "short" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects a wrong password with 401 and audits it", async () => {
    await signupAndLogin("wrong@example.com");
    const res = await post("/v1/auth/login", {
      email: "wrong@example.com",
      password: "not the password",
    });
    expect(res.statusCode).toBe(401);
    expect(res.json<ErrorResponse>().error.code).toBe("invalid_credentials");
    const audit = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.route, "/v1/auth/login"));
    expect(audit.some((a) => a.status === 401)).toBe(true);
  });

  it("limits login attempts to 10 a minute per IP", async () => {
    ip++;
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push(
        (await post("/v1/auth/login", { email: "nobody@example.com", password: "guess" + i }))
          .statusCode,
      );
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it("gives device clients a Bearer token that cookies can't stand in for", async () => {
    await signupAndLogin("device@example.com");
    const res = await post("/v1/auth/login", {
      email: "device@example.com",
      password: "correct horse battery",
      client: "device",
    });
    const { token } = res.json<{ token: string }>();
    const viaBearer = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(viaBearer.statusCode).toBe(200);
    const viaCookie = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { cookie: `edk_session=${token}` },
    });
    expect(viaCookie.statusCode).toBe(401);
  });

  it("logs out by deleting the session", async () => {
    const { cookie } = await signupAndLogin("logout@example.com");
    expect((await post("/v1/auth/logout", {}, { cookie })).statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/v1/me", headers: { cookie } })).statusCode,
    ).toBe(401);
  });
});

describe("CSRF", () => {
  it("blocks cookie requests from other origins or with no origin", async () => {
    const { cookie } = await signupAndLogin("csrf@example.com");
    const evil = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie, origin: "https://evil.example" },
    });
    expect(evil.statusCode).toBe(403);
    expect(evil.json<ErrorResponse>().error.code).toBe("csrf_failed");
    const noOrigin = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie },
    });
    expect(noOrigin.statusCode).toBe(403);
  });
});

describe("email verification and password reset", () => {
  it("verifies email once; the link can't be reused", async () => {
    await signupAndLogin("verify@example.com");
    const token = tokenFromEmail("verify@example.com");
    expect((await post("/v1/auth/verify-email", { token })).statusCode).toBe(200);
    expect((await post("/v1/auth/verify-email", { token })).statusCode).toBe(400);
  });

  it("resets the password, logs out other sessions, and the link works once", async () => {
    const { cookie } = await signupAndLogin("reset@example.com");
    expect(
      (await post("/v1/auth/password-reset/request", { email: "reset@example.com" })).statusCode,
    ).toBe(202);
    const token = tokenFromEmail("reset@example.com");
    const ok = await post("/v1/auth/password-reset/confirm", {
      token,
      password: "brand new password",
    });
    expect(ok.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/v1/me", headers: { cookie } })).statusCode,
    ).toBe(401);
    const reuse = await post("/v1/auth/password-reset/confirm", {
      token,
      password: "another new password",
    });
    expect(reuse.statusCode).toBe(400);
    const login = await post("/v1/auth/login", {
      email: "reset@example.com",
      password: "brand new password",
    });
    expect(login.statusCode).toBe(200);
  });

  it("rejects an expired reset link", async () => {
    await signupAndLogin("expired@example.com");
    await post("/v1/auth/password-reset/request", { email: "expired@example.com" });
    const token = tokenFromEmail("expired@example.com");
    await db.update(schema.authTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    const res = await post("/v1/auth/password-reset/confirm", {
      token,
      password: "too late password",
    });
    expect(res.statusCode).toBe(400);
  });

  it("gives the same answer for unknown emails", async () => {
    ip++;
    const res = await post("/v1/auth/password-reset/request", { email: "ghost@example.com" });
    expect(res.statusCode).toBe(202);
  });
});

describe("2FA and roles", () => {
  it("requires 2FA before a developer can use developer routes, then requires the code at login", async () => {
    const { cookie } = await signupAndLogin("dev@example.com");
    await db
      .update(schema.users)
      .set({ role: "developer" })
      .where(eq(schema.users.email, "dev@example.com"));

    const blocked = await app.inject({ method: "GET", url: "/test/dev-only", headers: { cookie } });
    expect(blocked.json<ErrorResponse>().error.code).toBe("totp_required");

    const { secret } = (await post("/v1/auth/2fa/setup", {}, { cookie })).json<{
      secret: string;
    }>();
    const totp = new TOTP({ secret: Secret.fromBase32(secret) });
    expect((await post("/v1/auth/2fa/enable", { code: "000000" }, { cookie })).statusCode).toBe(
      400,
    );
    expect(
      (await post("/v1/auth/2fa/enable", { code: totp.generate() }, { cookie })).statusCode,
    ).toBe(200);

    const [u] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, "dev@example.com"));
    expect(u!.totpSecret).not.toContain(secret); // encrypted at rest

    const allowed = await app.inject({ method: "GET", url: "/test/dev-only", headers: { cookie } });
    expect(allowed.statusCode).toBe(200);

    const noCode = await post("/v1/auth/login", {
      email: "dev@example.com",
      password: "correct horse battery",
    });
    expect(noCode.json<ErrorResponse>().error.code).toBe("totp_required");
    const withCode = await post("/v1/auth/login", {
      email: "dev@example.com",
      password: "correct horse battery",
      totp_code: totp.generate(),
    });
    expect(withCode.statusCode).toBe(200);
  });

  it("keeps players out of developer routes", async () => {
    const { cookie } = await signupAndLogin("player@example.com");
    const res = await app.inject({ method: "GET", url: "/test/dev-only", headers: { cookie } });
    expect(res.statusCode).toBe(403);
    expect(res.json<ErrorResponse>().error.code).toBe("forbidden");
  });
});
