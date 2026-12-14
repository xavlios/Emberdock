// Milestone 1 "done means": one game goes through every step with the real pieces:
// CLI upload -> review -> store -> add to library -> Rust download + verify -> update -> uninstall.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AddressInfo } from "node:net";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "../api/test/helpers.js";
import { apiClient } from "../cli/src/api.js";
import { push } from "../cli/src/push.js";
import { storageServer } from "./storage-server.js";

const run = promisify(execFile);
const CLIENT_DIR = new URL("../client", import.meta.url).pathname;
const s3 = await storageServer();
const t = await testApp({ RATE_LIMIT_PER_MINUTE: "10000" }, { storage: s3.storage });
await t.app.listen({ host: "127.0.0.1", port: 0 });
const API = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
const ORIGIN = t.env.APP_URL;

afterAll(async () => {
  await t.close();
  await s3.close();
});

let installer = "";
beforeAll(async () => {
  // Build once; then each install is a plain process run.
  await run("cargo", ["build", "-q", "-p", "emberdock-net", "--example", "install"], {
    cwd: CLIENT_DIR,
  });
  installer = join(
    CLIENT_DIR,
    "target",
    "debug",
    "examples",
    process.platform === "win32" ? "install.exe" : "install",
  );
});

async function post<T>(path: string, body: object, headers: Record<string, string> = {}) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => null)) as T,
    cookie: res.headers.get("set-cookie"),
  };
}

/** Signup + verify + device login; returns a Bearer token (and a cookie session for dev setup). */
async function account(email: string) {
  await post("/v1/auth/signup", { email, password: "end to end password" });
  await post("/v1/auth/verify-email", { token: t.tokenFromEmail(email) });
  const web = await post("/v1/auth/login", { email, password: "end to end password" });
  const cookie = web.cookie!.split(";")[0]!;
  return { cookie };
}

async function deviceToken(email: string, totp?: TOTP) {
  const res = await post<{ token: string }>("/v1/auth/login", {
    email,
    password: "end to end password",
    client: "device",
    ...(totp && { totp_code: totp.generate() }),
  });
  expect(res.status).toBe(200);
  return res.body.token;
}

async function withTotp(cookie: string) {
  const { body } = await post<{ secret: string }>("/v1/auth/2fa/setup", {}, { cookie });
  const totp = new TOTP({ secret: Secret.fromBase32(body.secret) });
  await post("/v1/auth/2fa/enable", { code: totp.generate() }, { cookie });
  return totp;
}

const install = (token: string, appId: string, dir: string, key: string) =>
  run(installer, [API, token, appId, dir, key]).then(
    (r) => r.stdout.trim(),
    (e: { stderr: string }) => Promise.reject(new Error(e.stderr.trim())),
  );

describe("milestone 1, end to end", () => {
  it("uploads with the CLI, sells (free) on the store, installs and patches with the Rust client", async () => {
    // --- Developer: account, profile, 2FA, app, CI token ---
    const devAcct = await account("dev@e2e.test");
    expect((await post("/v1/developer", { studio_name: "E2E Studio" }, devAcct)).status).toBe(201);
    await withTotp(devAcct.cookie);
    const { body: app } = await post<{ app_id: string }>("/v1/apps", { name: "Saltwind" }, devAcct);
    await fetch(`${API}/v1/apps/${app.app_id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: devAcct.cookie },
      body: JSON.stringify({ description: "A sailing game.", tags: ["Adventure"] }),
    });
    const { body: ci } = await post<{ token: string }>(
      "/v1/developer/tokens",
      {
        name: "ci",
        scopes: ["apps:read", "builds:write", "branches:write"],
        app_ids: [app.app_id],
      },
      devAcct,
    );

    // --- Build folder: >1 chunk, nested folder, empty file ---
    const src = await mkdtemp(join(tmpdir(), "edk-e2e-src-"));
    const exe = Buffer.alloc(1024 * 1024 * 2 + 777, 9);
    await writeFile(join(src, "Saltwind.exe"), exe);
    await mkdir(join(src, "data"));
    await writeFile(join(src, "data", "level1.pak"), "level one");
    await writeFile(join(src, "data", "empty.cfg"), "");

    // --- CLI push over real HTTP, to the storage server ---
    const cli = apiClient(API, ci.token);
    const first = await push(cli, app.app_id, src, { branch: "default" });
    expect(first.status).toBe("pending_review");

    // --- Admin review ---
    const adminAcct = await account("admin@e2e.test");
    await t.setRole("admin@e2e.test", "admin");
    await withTotp(adminAcct.cookie);
    expect(
      (await post(`/v1/admin/builds/${first.build_id}/review`, { decision: "approve" }, adminAcct))
        .status,
    ).toBe(200);

    // --- Store shows it; player adds it ---
    const store = (await (await fetch(`${API}/v1/store/apps`)).json()) as {
      apps: { app_id: string; size: number }[];
    };
    expect(store.apps).toContainEqual(
      expect.objectContaining({ app_id: app.app_id, size: exe.length + 9 }),
    );
    await account("player@e2e.test");
    const player = await deviceToken("player@e2e.test");
    expect(
      (await post(`/v1/library/${app.app_id}`, {}, { authorization: `Bearer ${player}` })).status,
    ).toBe(201);

    // --- Rust client installs it, checking the signature with the API's key ---
    const { public_key } = (await (await fetch(`${API}/v1/signing-key`)).json()) as {
      public_key: string;
    };
    const dest = await mkdtemp(join(tmpdir(), "edk-e2e-game-"));
    expect(await install(player, app.app_id, dest, public_key)).toBe(`installed ${first.build_id}`);
    expect(await readFile(join(dest, "Saltwind.exe"))).toEqual(exe);
    expect(await readFile(join(dest, "data", "level1.pak"), "utf8")).toBe("level one");
    expect(await readFile(join(dest, "data", "empty.cfg"), "utf8")).toBe("");

    // --- Patch: only the changed file is uploaded; the client updates in place ---
    await writeFile(join(src, "data", "level1.pak"), "level one, fixed");
    const before = s3.objects.size;
    const second = await push(cli, app.app_id, src, { branch: "default" });
    expect(second.status).toBe("ready");
    expect(s3.objects.size).toBe(before + 1);
    expect(await install(player, app.app_id, dest, public_key)).toBe(
      `installed ${second.build_id}`,
    );
    expect(await readFile(join(dest, "data", "level1.pak"), "utf8")).toBe("level one, fixed");

    // --- A player who doesn't own it gets nothing ---
    await account("freeloader@e2e.test");
    const freeloader = await deviceToken("freeloader@e2e.test");
    await expect(
      install(freeloader, app.app_id, await mkdtemp(join(tmpdir(), "edk-e2e-x-")), public_key),
    ).rejects.toThrow(/don't own/);

    // --- Wrong signing key: the client refuses before downloading anything ---
    const wrongKey = Buffer.alloc(32, 1).toString("base64");
    await expect(
      install(player, app.app_id, await mkdtemp(join(tmpdir(), "edk-e2e-k-")), wrongKey),
    ).rejects.toThrow(/signature/);

    // --- Tampered storage: the client catches the bad chunk and writes nothing ---
    for (const key of s3.objects.keys()) s3.tamper(key);
    const clean = await mkdtemp(join(tmpdir(), "edk-e2e-t-"));
    await expect(install(player, app.app_id, clean, public_key)).rejects.toThrow(
      /didn't match its hash/,
    );
    expect((await readdir(clean)).filter((f) => !f.endsWith(".edk-part"))).toEqual([]);
  });
});
