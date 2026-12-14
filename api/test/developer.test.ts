import { createHash, createPublicKey, verify } from "node:crypto";
import { eq } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";
import { afterAll, describe, expect, it } from "vitest";
import { CHUNK_SIZE } from "@emberdock/shared";
import { schema } from "../src/db/index.js";
import { ORIGIN, testApp, type ErrorResponse } from "./helpers.js";

const t = await testApp();
const { app, db, storage, tokenFromEmail } = t;
afterAll(t.close);

let ip = 0;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function client(auth: Record<string, string>) {
  const headers = { "content-type": "application/json", origin: ORIGIN, ...auth };
  return {
    get: (url: string) => app.inject({ method: "GET", url, headers }),
    post: (url: string, payload: object = {}) =>
      app.inject({ method: "POST", url, payload, headers }),
    put: (url: string, payload: object) => app.inject({ method: "PUT", url, payload, headers }),
    delete: (url: string) =>
      app.inject({ method: "DELETE", url, headers: { ...auth, origin: ORIGIN } }),
  };
}

/** A verified user with a developer profile and 2FA on, logged in with a cookie. */
async function developer(email: string, role: "developer" | "admin" = "developer") {
  ip++;
  const remoteAddress = `10.2.0.${ip}`;
  const send = (url: string, payload: object) =>
    app.inject({ method: "POST", url, payload, remoteAddress, headers: { origin: ORIGIN } });
  await send("/v1/auth/signup", { email, password: "developer password 1" });
  await send("/v1/auth/verify-email", { token: tokenFromEmail(email) });
  const login = await send("/v1/auth/login", { email, password: "developer password 1" });
  const cookie = `edk_session=${login.cookies.find((c) => c.name === "edk_session")!.value}`;
  const c = client({ cookie });
  expect((await c.post("/v1/developer", { studio_name: "Ashgrove Studio" })).statusCode).toBe(201);
  const { secret } = (await c.post("/v1/auth/2fa/setup")).json<{ secret: string }>();
  await c.post("/v1/auth/2fa/enable", {
    code: new TOTP({ secret: Secret.fromBase32(secret) }).generate(),
  });
  if (role === "admin")
    await db.update(schema.users).set({ role }).where(eq(schema.users.email, email));
  return c;
}

/** What `emberdock push` does: chunk files, ask what's missing, upload it, send the manifest. */
async function push(c: ReturnType<typeof client>, appId: string, files: Record<string, Buffer>) {
  const { build_id } = (await c.post(`/v1/apps/${appId}/builds`)).json<{ build_id: string }>();
  const entries = Object.entries(files).map(([path, data]) => {
    const chunks: Buffer[] = [];
    for (let i = 0; i < data.length; i += CHUNK_SIZE) chunks.push(data.subarray(i, i + CHUNK_SIZE));
    return { path, size: data.length, chunks };
  });
  const all = entries.flatMap((e) => e.chunks);
  const { missing } = (
    await c.post(`/v1/builds/${build_id}/chunks/missing`, { hashes: all.map(sha) })
  ).json<{
    missing: string[];
  }>();
  const toUpload = all.filter((b) => missing.includes(sha(b)));
  const unique = [...new Map(toUpload.map((b) => [sha(b), b])).values()];
  const res = await c.post(`/v1/builds/${build_id}/chunks/upload-urls`, {
    chunks: unique.map((b) => ({ hash: sha(b), size: b.length })),
  });
  const { uploads } = res.json<{
    uploads: Record<string, { url: string; headers: Record<string, string> }>;
  }>();
  for (const b of unique) storage.put(uploads[sha(b)]!.url, uploads[sha(b)]!.headers, b);
  const manifest = {
    format: 1,
    launch: { windows: Object.keys(files)[0] },
    files: entries.map((e) => ({ path: e.path, size: e.size, chunks: e.chunks.map(sha) })),
  };
  const done = await c.post(`/v1/builds/${build_id}/manifest`, { manifest });
  return { build_id, done, uploaded: unique.length };
}

const exe = Buffer.alloc(CHUNK_SIZE + 123, 7);
const data = Buffer.from("level data");

describe("developer upload", () => {
  it("runs the whole flow: app, push, review, default branch, signed manifest", async () => {
    const dev = await developer("flow@studio.test");
    const admin = await developer("admin@emberdock.test", "admin");
    const { app_id } = (await dev.post("/v1/apps", { name: "Saltwind" })).json<{
      app_id: string;
    }>();
    expect(app_id).toMatch(/^app_[0-9A-Za-z]{12}$/);

    const first = await push(dev, app_id, { "Saltwind.exe": exe, "data/level1.pak": data });
    expect(first.done.statusCode).toBe(200);
    expect(first.done.json()).toMatchObject({
      status: "pending_review",
      total_size: exe.length + data.length,
    });

    // Can't go live before review.
    const early = await dev.put(`/v1/apps/${app_id}/branches/default`, {
      build_id: first.build_id,
    });
    expect(early.json<ErrorResponse>().error.code).toBe("build_not_ready");

    expect(
      (await dev.post(`/v1/admin/builds/${first.build_id}/review`, { decision: "approve" }))
        .statusCode,
    ).toBe(403);
    expect(
      (await admin.post(`/v1/admin/builds/${first.build_id}/review`, { decision: "approve" }))
        .statusCode,
    ).toBe(200);
    expect((await dev.get(`/v1/apps/${app_id}/branches`)).json()).toEqual([
      { name: "default", build_id: first.build_id, has_password: false },
    ]);

    // The signature verifies with the published key over the exact stored JSON.
    const { public_key } = (await dev.get("/v1/signing-key")).json<{ public_key: string }>();
    const [b] = await db.select().from(schema.builds).where(eq(schema.builds.id, first.build_id));
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(public_key, "base64"),
      ]),
      format: "der",
      type: "spki",
    });
    expect(
      verify(
        null,
        Buffer.from(b!.signedManifest!),
        key,
        Buffer.from(b!.manifestSignature!, "base64"),
      ),
    ).toBe(true);
    expect(JSON.parse(b!.signedManifest!)).toMatchObject({ app_id, build_id: first.build_id });

    // A patch only uploads what changed, and later builds skip review.
    const second = await push(dev, app_id, {
      "Saltwind.exe": exe,
      "data/level1.pak": Buffer.from("level data v2"),
    });
    expect(second.uploaded).toBe(1);
    expect(second.done.json()).toMatchObject({ status: "ready" });
    expect(
      (
        await dev.put(`/v1/apps/${app_id}/branches/beta`, {
          build_id: second.build_id,
          password: "testers-only",
        })
      ).statusCode,
    ).toBe(200);
  });

  it("rejects manifests with unsafe paths, wrong sizes or chunks that never arrived", async () => {
    const dev = await developer("bad@studio.test");
    const { app_id } = (await dev.post("/v1/apps", { name: "Bad Game" })).json<{
      app_id: string;
    }>();

    const { build_id } = (await dev.post(`/v1/apps/${app_id}/builds`)).json<{ build_id: string }>();
    const traversal = await dev.post(`/v1/builds/${build_id}/manifest`, {
      manifest: {
        format: 1,
        launch: { windows: "../evil.exe" },
        files: [{ path: "../evil.exe", size: 0, chunks: [] }],
      },
    });
    expect(traversal.statusCode).toBe(400);

    const lie = await dev.post(`/v1/builds/${build_id}/manifest`, {
      manifest: {
        format: 1,
        launch: { windows: "a.exe" },
        files: [{ path: "a.exe", size: 5, chunks: ["f".repeat(64)] }],
      },
    });
    expect(lie.statusCode).toBe(422);
    expect(lie.json<ErrorResponse>().error.message).toMatch(/never uploaded/);

    // Declared but not actually uploaded to storage.
    const chunk = Buffer.from("hello");
    await dev.post(`/v1/builds/${build_id}/chunks/upload-urls`, {
      chunks: [{ hash: sha(chunk), size: 5 }],
    });
    const notStored = await dev.post(`/v1/builds/${build_id}/manifest`, {
      manifest: {
        format: 1,
        launch: { windows: "a.exe" },
        files: [{ path: "a.exe", size: 5, chunks: [sha(chunk)] }],
      },
    });
    expect(notStored.json<ErrorResponse>().error.message).toMatch(/not in storage/);
  });

  it("storage refuses bytes that don't match the signed checksum", async () => {
    const dev = await developer("swap@studio.test");
    const { app_id } = (await dev.post("/v1/apps", { name: "Swap" })).json<{ app_id: string }>();
    const { build_id } = (await dev.post(`/v1/apps/${app_id}/builds`)).json<{ build_id: string }>();
    const real = Buffer.from("real");
    const { uploads } = (
      await dev.post(`/v1/builds/${build_id}/chunks/upload-urls`, {
        chunks: [{ hash: sha(real), size: 4 }],
      })
    ).json<{ uploads: Record<string, { url: string; headers: Record<string, string> }> }>();
    const u = uploads[sha(real)]!;
    expect(() => storage.put(u.url, u.headers, Buffer.from("fake"))).toThrow(/rejected/);
  });

  it("hides other developers' apps and enforces token scopes", async () => {
    const owner = await developer("owner@studio.test");
    const other = await developer("other@studio.test");
    const { app_id } = (await owner.post("/v1/apps", { name: "Mine" })).json<{ app_id: string }>();
    expect((await other.post(`/v1/apps/${app_id}/builds`)).statusCode).toBe(404);

    const readOnly = (
      await owner.post("/v1/developer/tokens", { name: "ci", scopes: ["apps:read"] })
    ).json<{
      id: string;
      token: string;
    }>();
    expect(readOnly.token).toMatch(/^edk_/);
    const ci = client({ authorization: `Bearer ${readOnly.token}` });
    expect((await ci.get("/v1/apps")).json()).toEqual([{ app_id, name: "Mine", status: "draft" }]);
    const noScope = await ci.post(`/v1/apps/${app_id}/builds`);
    expect(noScope.json<ErrorResponse>().error.code).toBe("missing_scope");

    // Tokens can't make more tokens, and revoked tokens stop working.
    expect(
      (await ci.post("/v1/developer/tokens", { name: "x", scopes: ["apps:read"] })).statusCode,
    ).toBe(401);
    expect((await owner.delete(`/v1/developer/tokens/${readOnly.id}`)).statusCode).toBe(204);
    expect((await ci.get("/v1/apps")).statusCode).toBe(401);

    const [row] = await db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.id, readOnly.id));
    expect(row!.tokenHash).not.toBe(readOnly.token);
  });

  it("limits a token to the apps it was made for", async () => {
    const dev = await developer("scoped@studio.test");
    const a = (await dev.post("/v1/apps", { name: "A" })).json<{ app_id: string }>().app_id;
    const b = (await dev.post("/v1/apps", { name: "B" })).json<{ app_id: string }>().app_id;
    const { token } = (
      await dev.post("/v1/developer/tokens", {
        name: "a-only",
        scopes: ["apps:read", "builds:write"],
        app_ids: [a],
      })
    ).json<{ token: string }>();
    const ci = client({ authorization: `Bearer ${token}` });
    expect((await ci.post(`/v1/apps/${a}/builds`)).statusCode).toBe(201);
    expect((await ci.post(`/v1/apps/${b}/builds`)).statusCode).toBe(404);
  });

  it("requires a verified email to become a developer", async () => {
    ip++;
    const remoteAddress = `10.2.0.${ip}`;
    const send = (url: string, payload: object) =>
      app.inject({ method: "POST", url, payload, remoteAddress, headers: { origin: ORIGIN } });
    await send("/v1/auth/signup", {
      email: "unverified@studio.test",
      password: "developer password 1",
    });
    const login = await send("/v1/auth/login", {
      email: "unverified@studio.test",
      password: "developer password 1",
    });
    const c = client({ cookie: `edk_session=${login.cookies[0]!.value}` });
    const res = await c.post("/v1/developer", { studio_name: "Nope" });
    expect(res.json<ErrorResponse>().error.code).toBe("email_not_verified");
  });
});
