import { afterAll, describe, expect, it } from "vitest";
import { schema } from "../src/db/index.js";
import { ORIGIN, testApp } from "./helpers.js";

const t = await testApp();
const { app, db } = t;
afterAll(t.close);

const [owner] = await db
  .insert(schema.users)
  .values({ email: "o@x.test", passwordHash: "x" })
  .returning();
const [dev] = await db
  .insert(schema.developers)
  .values({ name: "Ashgrove Studio", ownerUserId: owner!.id })
  .returning();
await db.insert(schema.apps).values([
  {
    id: "app_LIVE00000001",
    developerId: dev!.id,
    name: "Ironvale",
    status: "live",
    tags: ["Adventure"],
    description: "<script>alert(1)</script>",
  },
  { id: "app_DRAFT0000001", developerId: dev!.id, name: "Secret", status: "draft" },
]);
await db.insert(schema.builds).values({
  id: "bld_LIVE00000001",
  appId: "app_LIVE00000001",
  status: "ready",
  totalSize: 1234,
  createdBy: owner!.id,
});
await db
  .insert(schema.branches)
  .values({ appId: "app_LIVE00000001", name: "default", buildId: "bld_LIVE00000001" });

async function player(email: string) {
  const send = (url: string, payload: object) =>
    app.inject({
      method: "POST",
      url,
      payload,
      headers: { origin: ORIGIN },
      remoteAddress: "10.3.0.1",
    });
  await send("/v1/auth/signup", { email, password: "player password 12" });
  const login = await send("/v1/auth/login", { email, password: "player password 12" });
  return `edk_session=${login.cookies[0]!.value}`;
}

describe("store", () => {
  it("lists only live games, with developer and download size", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/store/apps" });
    expect(res.json()).toEqual({
      apps: [
        expect.objectContaining({
          app_id: "app_LIVE00000001",
          name: "Ironvale",
          developer: "Ashgrove Studio",
          size: 1234,
        }),
      ],
      next_page: null,
    });
  });

  it("hides draft games", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/v1/store/apps/app_DRAFT0000001" })).statusCode,
    ).toBe(404);
  });

  it("returns descriptions as plain data (the website escapes them)", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/store/apps/app_LIVE00000001" });
    expect(res.json<{ description: string }>().description).toBe("<script>alert(1)</script>");
    expect(res.headers["content-type"]).toMatch(/application\/json/);
  });

  it("adds a free game to the library, once, and only live games", async () => {
    const cookie = await player("p@x.test");
    const add = (id: string) =>
      app.inject({ method: "POST", url: `/v1/library/${id}`, headers: { cookie, origin: ORIGIN } });
    expect((await add("app_LIVE00000001")).statusCode).toBe(201);
    expect((await add("app_LIVE00000001")).statusCode).toBe(201);
    expect((await add("app_DRAFT0000001")).statusCode).toBe(404);
    const lib = await app.inject({ method: "GET", url: "/v1/library", headers: { cookie } });
    expect(lib.json<{ app_id: string }[]>().map((a) => a.app_id)).toEqual(["app_LIVE00000001"]);
  });

  it("needs a login to add games", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/library/app_LIVE00000001",
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(401);
  });
});
