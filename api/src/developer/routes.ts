import { and, desc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { z } from "zod";
import {
  CHUNK_SIZE,
  ChunkHash,
  Manifest,
  manifestProblems,
  type SignedManifest,
} from "@emberdock/shared";
import { schema, type Db } from "../db/index.js";
import type { Env } from "../env.js";
import { hashToken, newToken } from "../auth/crypto.js";
import { hashPassword } from "../auth/passwords.js";
import { API_TOKEN_PREFIX, requireAuth, requireRole, type ApiScope } from "../auth/plugin.js";
import type { ManifestSigner } from "../signing.js";
import { chunkKey, type Storage } from "../storage.js";
import { publicId } from "./ids.js";

const AppId = z.string().regex(/^app_[0-9A-Za-z]{12}$/);
const BuildId = z.string().regex(/^bld_[0-9A-Za-z]{12}$/);
const BranchName = z.string().regex(/^[a-z0-9-]{1,32}$/);
const MAX_TOKEN_DAYS = 365;

interface Developer {
  developerId: string;
  /** null when the request came from an API token rather than a logged-in developer. */
  userId: string | null;
  allows(scope: ApiScope, appId?: string): boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    developer: Developer | null;
  }
}

export function developerRoutes(env: Env, db: Db, storage: Storage, signer: ManifestSigner) {
  const fail = (
    reply: FastifyReply,
    req: FastifyRequest,
    status: number,
    code: string,
    message: string,
  ) => reply.status(status).send({ error: { code, message, request_id: req.id } });

  /** preHandler: the caller is a developer (logged in with 2FA, or an API token with `scope`). */
  const asDeveloper = (scope: ApiScope) => async (req: FastifyRequest, reply: FastifyReply) => {
    const t = req.apiToken;
    if (t) {
      if (!t.scopes.includes(scope))
        return fail(reply, req, 403, "missing_scope", `This token needs the ${scope} scope.`);
      req.developer = {
        developerId: t.developerId,
        userId: null,
        allows: (s, appId) =>
          t.scopes.includes(s) && (!appId || !t.appIds || t.appIds.includes(appId)),
      };
      return;
    }
    const gate = await requireRole("developer", "admin")(req, reply);
    if (reply.sent) return gate;
    const [dev] = await db
      .select({ id: schema.developers.id })
      .from(schema.developers)
      .where(eq(schema.developers.ownerUserId, req.auth!.userId));
    if (!dev)
      return fail(reply, req, 403, "no_developer_profile", "Create a developer profile first.");
    req.developer = { developerId: dev.id, userId: req.auth!.userId, allows: () => true };
  };

  /** Loads an app the caller may use, or answers 404 (never reveal other developers' apps). */
  async function ownApp(req: FastifyRequest, reply: FastifyReply, appId: string, scope: ApiScope) {
    const d = req.developer!;
    const [app] = await db
      .select()
      .from(schema.apps)
      .where(and(eq(schema.apps.id, appId), eq(schema.apps.developerId, d.developerId)));
    if (!app || !d.allows(scope, appId)) {
      void fail(reply, req, 404, "not_found", "No such app.");
      return null;
    }
    return app;
  }

  async function ownBuild(
    req: FastifyRequest,
    reply: FastifyReply,
    buildId: string,
    scope: ApiScope,
  ) {
    const [build] = await db.select().from(schema.builds).where(eq(schema.builds.id, buildId));
    const app = build && (await ownApp(req, reply, build.appId, scope));
    if (!build) void fail(reply, req, 404, "not_found", "No such build.");
    return app ? { build, app } : null;
  }

  const buildView = (b: typeof schema.builds.$inferSelect) => ({
    build_id: b.id,
    app_id: b.appId,
    status: b.status,
    total_size: b.totalSize,
    rejection_reason: b.rejectionReason,
    created_at: b.createdAt.toISOString(),
  });

  return async (app: FastifyInstance) => {
    app.decorateRequest("developer", null);
    const r = app.withTypeProvider<ZodTypeProvider>();

    // Public: the key the client uses to verify manifests. Ship it inside the client too, so a
    // compromised API can't hand out a different one.
    r.get("/signing-key", async () => ({ alg: "Ed25519", public_key: signer.publicKey }));

    r.post(
      "/developer",
      {
        preHandler: requireAuth,
        schema: { body: z.object({ studio_name: z.string().trim().min(2).max(80) }) },
      },
      async (req, reply) => {
        const a = req.auth!;
        if (!a.emailVerified)
          return fail(reply, req, 403, "email_not_verified", "Verify your email first.");
        const [existing] = await db
          .select()
          .from(schema.developers)
          .where(eq(schema.developers.ownerUserId, a.userId));
        if (existing)
          return fail(
            reply,
            req,
            409,
            "already_developer",
            "You already have a developer profile.",
          );
        const [dev] = await db.transaction(async (tx) => {
          if (a.role === "player") {
            await tx
              .update(schema.users)
              .set({ role: "developer" })
              .where(eq(schema.users.id, a.userId));
          }
          return tx
            .insert(schema.developers)
            .values({ name: req.body.studio_name, ownerUserId: a.userId })
            .returning();
        });
        return reply
          .status(201)
          .send({ developer_id: dev!.id, next: "Turn on 2FA to use developer routes." });
      },
    );

    // --- API tokens (only from a logged-in session, never from another token) ---
    r.post(
      "/developer/tokens",
      {
        preHandler: [requireRole("developer", "admin"), asDeveloper("apps:read")],
        schema: {
          body: z.object({
            name: z.string().trim().min(1).max(60),
            scopes: z.array(z.enum(schema.apiTokenScope.enumValues)).min(1),
            app_ids: z.array(AppId).max(100).nullable().default(null),
            expires_in_days: z.number().int().min(1).max(MAX_TOKEN_DAYS).default(90),
          }),
        },
      },
      async (req, reply) => {
        if (!req.developer!.userId)
          return fail(reply, req, 403, "session_required", "Create tokens while logged in.");
        const { name, scopes, app_ids, expires_in_days } = req.body;
        if (app_ids) {
          const owned = await db
            .select({ id: schema.apps.id })
            .from(schema.apps)
            .where(
              and(
                inArray(schema.apps.id, app_ids),
                eq(schema.apps.developerId, req.developer!.developerId),
              ),
            );
          if (owned.length !== new Set(app_ids).size)
            return fail(reply, req, 404, "not_found", "No such app.");
        }
        const token = API_TOKEN_PREFIX + newToken();
        const expiresAt = new Date(Date.now() + expires_in_days * 86_400_000);
        const [row] = await db
          .insert(schema.apiTokens)
          .values({
            tokenHash: hashToken(token),
            developerId: req.developer!.developerId,
            name,
            scopes,
            appIds: app_ids,
            createdBy: req.developer!.userId,
            expiresAt,
          })
          .returning({ id: schema.apiTokens.id });
        // The only time the token is ever shown.
        return reply.status(201).send({ id: row!.id, token, expires_at: expiresAt.toISOString() });
      },
    );

    r.get("/developer/tokens", { preHandler: asDeveloper("apps:read") }, async (req) => {
      const rows = await db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.developerId, req.developer!.developerId))
        .orderBy(desc(schema.apiTokens.createdAt));
      return rows.map((t) => ({
        id: t.id,
        name: t.name,
        scopes: t.scopes,
        app_ids: t.appIds,
        expires_at: t.expiresAt.toISOString(),
        revoked: t.revokedAt !== null,
        last_used_at: t.lastUsedAt?.toISOString() ?? null,
      }));
    });

    r.delete(
      "/developer/tokens/:id",
      { preHandler: asDeveloper("apps:read"), schema: { params: z.object({ id: z.uuid() }) } },
      async (req, reply) => {
        const [t] = await db
          .update(schema.apiTokens)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(schema.apiTokens.id, req.params.id),
              eq(schema.apiTokens.developerId, req.developer!.developerId),
            ),
          )
          .returning({ id: schema.apiTokens.id });
        if (!t) return fail(reply, req, 404, "not_found", "No such token.");
        return reply.status(204).send();
      },
    );

    // --- Apps ---
    r.post(
      "/apps",
      {
        preHandler: asDeveloper("apps:read"),
        schema: { body: z.object({ name: z.string().trim().min(1).max(100) }) },
      },
      async (req, reply) => {
        if (!req.developer!.userId)
          return fail(reply, req, 403, "session_required", "Create apps while logged in.");
        const [a] = await db
          .insert(schema.apps)
          .values({
            id: publicId("app"),
            developerId: req.developer!.developerId,
            name: req.body.name,
          })
          .returning();
        return reply.status(201).send({ app_id: a!.id, name: a!.name, status: a!.status });
      },
    );

    r.patch(
      "/apps/:appId",
      {
        preHandler: asDeveloper("apps:read"),
        schema: {
          params: z.object({ appId: AppId }),
          body: z.object({
            name: z.string().trim().min(1).max(100).optional(),
            description: z.string().max(10_000).optional(),
            tags: z.array(z.string().trim().min(1).max(24)).max(10).optional(),
          }),
        },
      },
      async (req, reply) => {
        if (!req.developer!.userId)
          return fail(reply, req, 403, "session_required", "Edit store pages while logged in.");
        const a = await ownApp(req, reply, req.params.appId, "apps:read");
        if (!a) return;
        const { name, description, tags } = req.body;
        const [u] = await db
          .update(schema.apps)
          .set({
            ...(name !== undefined && { name }),
            ...(description !== undefined && { description }),
            ...(tags !== undefined && { tags }),
          })
          .where(eq(schema.apps.id, a.id))
          .returning();
        return {
          app_id: u!.id,
          name: u!.name,
          description: u!.description,
          tags: u!.tags,
          status: u!.status,
        };
      },
    );

    r.get("/apps", { preHandler: asDeveloper("apps:read") }, async (req) => {
      const rows = await db
        .select()
        .from(schema.apps)
        .where(eq(schema.apps.developerId, req.developer!.developerId));
      return rows
        .filter((a) => req.developer!.allows("apps:read", a.id))
        .map((a) => ({ app_id: a.id, name: a.name, status: a.status }));
    });

    // --- Builds ---
    r.post(
      "/apps/:appId/builds",
      { preHandler: asDeveloper("builds:write"), schema: { params: z.object({ appId: AppId }) } },
      async (req, reply) => {
        const a = await ownApp(req, reply, req.params.appId, "builds:write");
        if (!a) return;
        // Token-made builds are attributed to the developer's owner account.
        const createdBy =
          req.developer!.userId ??
          (
            await db
              .select({ owner: schema.developers.ownerUserId })
              .from(schema.developers)
              .where(eq(schema.developers.id, a.developerId))
          )[0]!.owner;
        const [b] = await db
          .insert(schema.builds)
          .values({ id: publicId("bld"), appId: a.id, createdBy })
          .returning();
        return reply.status(201).send({ build_id: b!.id });
      },
    );

    r.get(
      "/apps/:appId/builds",
      { preHandler: asDeveloper("apps:read"), schema: { params: z.object({ appId: AppId }) } },
      async (req, reply) => {
        const a = await ownApp(req, reply, req.params.appId, "apps:read");
        if (!a) return;
        const rows = await db
          .select()
          .from(schema.builds)
          .where(eq(schema.builds.appId, a.id))
          .orderBy(desc(schema.builds.createdAt))
          .limit(100);
        return rows.map(buildView);
      },
    );

    r.get(
      "/builds/:buildId",
      { preHandler: asDeveloper("apps:read"), schema: { params: z.object({ buildId: BuildId }) } },
      async (req, reply) => {
        const found = await ownBuild(req, reply, req.params.buildId, "apps:read");
        return found ? buildView(found.build) : undefined;
      },
    );

    r.post(
      "/builds/:buildId/chunks/missing",
      {
        preHandler: asDeveloper("builds:write"),
        schema: {
          params: z.object({ buildId: BuildId }),
          body: z.object({ hashes: z.array(ChunkHash).max(1000) }),
        },
      },
      async (req, reply) => {
        const found = await ownBuild(req, reply, req.params.buildId, "builds:write");
        if (!found) return;
        if (req.body.hashes.length === 0) return { missing: [] };
        // A chunk is present if a finished build of this app already uses it.
        const present = await db
          .selectDistinct({ hash: schema.buildChunks.chunkHash })
          .from(schema.buildChunks)
          .innerJoin(schema.builds, eq(schema.builds.id, schema.buildChunks.buildId))
          .where(
            and(
              eq(schema.builds.appId, found.app.id),
              isNotNull(schema.builds.signedManifest),
              inArray(schema.buildChunks.chunkHash, req.body.hashes),
            ),
          );
        const have = new Set(present.map((p) => p.hash));
        return { missing: [...new Set(req.body.hashes)].filter((h) => !have.has(h)) };
      },
    );

    r.post(
      "/builds/:buildId/chunks/upload-urls",
      {
        preHandler: asDeveloper("builds:write"),
        schema: {
          params: z.object({ buildId: BuildId }),
          body: z.object({
            chunks: z
              .array(z.object({ hash: ChunkHash, size: z.number().int().min(1).max(CHUNK_SIZE) }))
              .max(1000),
          }),
        },
      },
      async (req, reply) => {
        const found = await ownBuild(req, reply, req.params.buildId, "builds:write");
        if (!found) return;
        if (found.build.status !== "uploading")
          return fail(reply, req, 409, "build_closed", "This build is finished.");
        if (req.body.chunks.length === 0) return { uploads: {} };
        await db
          .insert(schema.buildChunks)
          .values(
            req.body.chunks.map((c) => ({
              buildId: found.build.id,
              chunkHash: c.hash,
              size: c.size,
            })),
          )
          .onConflictDoNothing();
        const uploads = Object.fromEntries(
          await Promise.all(
            req.body.chunks.map(
              async (c) =>
                [
                  c.hash,
                  await storage.uploadUrl(chunkKey(found.app.id, c.hash), c.hash, c.size),
                ] as const,
            ),
          ),
        );
        return { uploads };
      },
    );

    r.post(
      "/builds/:buildId/manifest",
      {
        preHandler: asDeveloper("builds:write"),
        bodyLimit: 64 * 1024 * 1024,
        schema: { params: z.object({ buildId: BuildId }), body: z.object({ manifest: Manifest }) },
      },
      async (req, reply) => {
        const found = await ownBuild(req, reply, req.params.buildId, "builds:write");
        if (!found) return;
        const { build, app: a } = found;
        if (build.status !== "uploading")
          return fail(reply, req, 409, "build_closed", "This build is finished.");
        const manifest = req.body.manifest;
        const problems = manifestProblems(manifest);

        // Sizes the uploader declared for chunks of this build, plus chunks reused from earlier builds.
        const used = [...new Set(manifest.files.flatMap((f) => f.chunks))];
        const known = new Map<string, number>();
        const inFinishedBuild = new Set<string>(); // already verified to be in storage
        for (let i = 0; i < used.length; i += 5000) {
          const rows = await db
            .select({
              hash: schema.buildChunks.chunkHash,
              size: schema.buildChunks.size,
              signed: schema.builds.signedManifest,
            })
            .from(schema.buildChunks)
            .innerJoin(schema.builds, eq(schema.builds.id, schema.buildChunks.buildId))
            .where(
              and(
                eq(schema.builds.appId, a.id),
                inArray(schema.buildChunks.chunkHash, used.slice(i, i + 5000)),
              ),
            );
          for (const r of rows) {
            known.set(r.hash, r.size);
            if (r.signed !== null) inFinishedBuild.add(r.hash);
          }
        }

        let total = 0;
        for (const f of manifest.files) {
          total += f.size;
          let sum = 0;
          f.chunks.forEach((h, i) => {
            const size = known.get(h);
            if (size === undefined)
              return problems.push(`${f.path}: chunk ${h.slice(0, 12)}… was never uploaded`);
            if (i < f.chunks.length - 1 && size !== CHUNK_SIZE)
              problems.push(`${f.path}: chunk ${i} must be ${CHUNK_SIZE} bytes`);
            sum += size;
          });
          if (f.chunks.every((h) => known.has(h)) && sum !== f.size) {
            problems.push(`${f.path}: chunks add up to ${sum} bytes, file says ${f.size}`);
          }
        }
        if (total > env.MAX_BUILD_BYTES)
          problems.push(`build is ${total} bytes; the limit is ${env.MAX_BUILD_BYTES}`);
        if (problems.length === 0) {
          // shortcut: one HEAD per new chunk; switch to listing the app's prefix once builds get large.
          const newInThisBuild = used.filter((h) => !inFinishedBuild.has(h));
          const missing: string[] = [];
          await Promise.all(
            newInThisBuild.map(async (h) => {
              if (!(await storage.exists(chunkKey(a.id, h)))) missing.push(h);
            }),
          );
          for (const h of missing) problems.push(`chunk ${h.slice(0, 12)}… is not in storage yet`);
        }
        if (problems.length > 0) {
          return reply.status(422).send({
            error: {
              code: "invalid_manifest",
              message: problems.slice(0, 20).join("; "),
              request_id: req.id,
            },
          });
        }

        const signed: SignedManifest = { app_id: a.id, build_id: build.id, manifest };
        const signedManifest = JSON.stringify(signed);
        // The first build of a new app waits for a person to review it.
        const status = a.status === "draft" ? "pending_review" : "ready";
        await db.transaction(async (tx) => {
          await tx.delete(schema.buildChunks).where(eq(schema.buildChunks.buildId, build.id));
          for (let i = 0; i < used.length; i += 5000) {
            await tx
              .insert(schema.buildChunks)
              .values(
                used
                  .slice(i, i + 5000)
                  .map((h) => ({ buildId: build.id, chunkHash: h, size: known.get(h)! })),
              );
          }
          await tx
            .update(schema.builds)
            .set({
              manifest,
              signedManifest,
              manifestSignature: signer.sign(signedManifest),
              totalSize: total,
              status,
            })
            .where(eq(schema.builds.id, build.id));
          if (a.status === "draft")
            await tx
              .update(schema.apps)
              .set({ status: "pending_review" })
              .where(eq(schema.apps.id, a.id));
        });
        return { build_id: build.id, status, total_size: total };
      },
    );

    // --- Branches ---
    r.get(
      "/apps/:appId/branches",
      { preHandler: asDeveloper("apps:read"), schema: { params: z.object({ appId: AppId }) } },
      async (req, reply) => {
        const a = await ownApp(req, reply, req.params.appId, "apps:read");
        if (!a) return;
        const rows = await db.select().from(schema.branches).where(eq(schema.branches.appId, a.id));
        return rows.map((b) => ({
          name: b.name,
          build_id: b.buildId,
          has_password: b.passwordHash !== null,
        }));
      },
    );

    r.put(
      "/apps/:appId/branches/:name",
      {
        preHandler: asDeveloper("branches:write"),
        schema: {
          params: z.object({ appId: AppId, name: BranchName }),
          body: z.object({
            build_id: BuildId,
            password: z.string().min(8).max(128).nullable().default(null),
          }),
        },
      },
      async (req, reply) => {
        const a = await ownApp(req, reply, req.params.appId, "branches:write");
        if (!a) return;
        const [b] = await db
          .select()
          .from(schema.builds)
          .where(and(eq(schema.builds.id, req.body.build_id), eq(schema.builds.appId, a.id)));
        if (!b) return fail(reply, req, 404, "not_found", "No such build.");
        if (b.status !== "ready")
          return fail(reply, req, 409, "build_not_ready", `Build is ${b.status}.`);
        if (req.params.name === "default" && req.body.password) {
          return fail(
            reply,
            req,
            400,
            "default_branch_password",
            "The default branch can't have a password.",
          );
        }
        const passwordHash = req.body.password ? await hashPassword(req.body.password) : null;
        await db
          .insert(schema.branches)
          .values({ appId: a.id, name: req.params.name, buildId: b.id, passwordHash })
          .onConflictDoUpdate({
            target: [schema.branches.appId, schema.branches.name],
            set: { buildId: b.id, passwordHash, updatedAt: new Date() },
          });
        return { name: req.params.name, build_id: b.id };
      },
    );

    // --- Review (admin) ---
    r.post(
      "/admin/builds/:buildId/review",
      {
        preHandler: requireRole("admin"),
        schema: {
          params: z.object({ buildId: BuildId }),
          body: z.discriminatedUnion("decision", [
            z.object({ decision: z.literal("approve") }),
            z.object({ decision: z.literal("reject"), reason: z.string().trim().min(3).max(500) }),
          ]),
        },
      },
      async (req, reply) => {
        const [b] = await db
          .select()
          .from(schema.builds)
          .where(eq(schema.builds.id, req.params.buildId));
        if (!b) return fail(reply, req, 404, "not_found", "No such build.");
        if (b.status !== "pending_review")
          return fail(reply, req, 409, "not_pending", `Build is ${b.status}.`);
        if (req.body.decision === "reject") {
          await db
            .update(schema.builds)
            .set({ status: "rejected", rejectionReason: req.body.reason })
            .where(eq(schema.builds.id, b.id));
          return { build_id: b.id, status: "rejected" };
        }
        await db.transaction(async (tx) => {
          await tx.update(schema.builds).set({ status: "ready" }).where(eq(schema.builds.id, b.id));
          await tx
            .update(schema.apps)
            .set({ status: "live" })
            .where(and(eq(schema.apps.id, b.appId), ne(schema.apps.status, "removed")));
          // First approved build becomes the default branch, so the game is downloadable right away.
          await tx
            .insert(schema.branches)
            .values({ appId: b.appId, name: "default", buildId: b.id })
            .onConflictDoNothing();
        });
        return { build_id: b.id, status: "ready" };
      },
    );
  };
}
