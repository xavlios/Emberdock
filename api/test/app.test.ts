import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../src/db/index.js";
import { loadEnv } from "../src/env.js";
import { ORIGIN, testApp, type ErrorResponse } from "./helpers.js";

const { app, db, close } = await testApp({ RATE_LIMIT_PER_MINUTE: "5" });
afterAll(close);

describe("api foundation", () => {
  it("reports healthy when the database answers", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    expect(res.headers["x-request-id"]).toMatch(/^req_/);
  });

  it("sends security headers", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["strict-transport-security"]).toBeDefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBeDefined();
  });

  it("only allows configured CORS origins", async () => {
    const ok = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: ORIGIN },
    });
    expect(ok.headers["access-control-allow-origin"]).toBe(ORIGIN);
    const bad = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(bad.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("returns errors in the documented shape", async () => {
    const res = await app.inject({ method: "GET", url: "/nope", remoteAddress: "10.0.0.1" });
    expect(res.statusCode).toBe(404);
    const body = res.json<ErrorResponse>();
    expect(body.error.code).toBe("not_found");
    expect(body.error.message).toBe("No such route.");
    expect(body.error.request_id).toBe(res.headers["x-request-id"]);
  });

  it("rate limits per IP and writes the 429 to the audit log", async () => {
    const hit = () => app.inject({ method: "GET", url: "/nope", remoteAddress: "10.0.0.2" });
    for (let i = 0; i < 5; i++) expect((await hit()).statusCode).toBe(404);
    const limited = await hit();
    expect(limited.statusCode).toBe(429);
    expect(limited.json<ErrorResponse>().error.code).toBe("rate_limited");

    const rows = await db.select().from(schema.auditLog);
    expect(rows).toContainEqual(
      expect.objectContaining({ event: "rate_limited", ip: "10.0.0.2", status: 429 }),
    );
  });
});

describe("loadEnv", () => {
  const base = {
    DATABASE_URL: "postgres://u@localhost/db",
    TOTP_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    MANIFEST_SIGNING_KEY: "dGVzdA==",
  };

  it("treats an empty optional var as unset", () => {
    expect(loadEnv({ ...base, SMTP_URL: "" }).SMTP_URL).toBeUndefined();
  });

  it("requires SMTP and https links in production", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "production" })).toThrow(
      /SMTP_URL[\s\S]*R2_BUCKET[\s\S]*APP_URL/,
    );
  });

  it("fails fast without naming secret values", () => {
    expect(() => loadEnv({ DATABASE_URL: "mysql://root:hunter2@db/x" })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ DATABASE_URL: "mysql://root:hunter2@db/x" })).not.toThrow(/hunter2/);
  });
});
