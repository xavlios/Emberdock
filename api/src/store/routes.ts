import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { verify as verifyArgon2 } from "@node-rs/argon2";
import { ChunkHash } from "@emberdock/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { z } from "zod";
import { schema, type Db } from "../db/index.js";
import { requireAuth } from "../auth/plugin.js";
import { chunkKey, type Storage } from "../storage.js";

const AppId = z.string().regex(/^app_[0-9A-Za-z]{12}$/);
const BranchQuery = z.object({
  branch: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .default("default"),
});
const PAGE_SIZE = 24;

/** Public store data plus the player's library. Only live apps are ever visible here. */
export function storeRoutes(db: Db, storage: Storage) {
  const fail = (
    reply: FastifyReply,
    req: FastifyRequest,
    status: number,
    code: string,
    message: string,
  ) => reply.status(status).send({ error: { code, message, request_id: req.id } });

  /** The build the player may download: they own the app, the branch exists, and its password matches. */
  async function downloadableBuild(
    req: FastifyRequest,
    reply: FastifyReply,
    appId: string,
    branch: string,
  ) {
    const [owned] = await db
      .select({ appId: schema.entitlements.appId })
      .from(schema.entitlements)
      .innerJoin(schema.apps, eq(schema.apps.id, schema.entitlements.appId))
      .where(
        and(
          eq(schema.entitlements.userId, req.auth!.userId),
          eq(schema.entitlements.appId, appId),
          isNull(schema.entitlements.revokedAt),
          eq(schema.apps.status, "live"),
        ),
      );
    if (!owned) return void fail(reply, req, 404, "not_owned", "You don't own this game.");
    const [b] = await db
      .select({ branch: schema.branches, build: schema.builds })
      .from(schema.branches)
      .innerJoin(schema.builds, eq(schema.builds.id, schema.branches.buildId))
      .where(and(eq(schema.branches.appId, appId), eq(schema.branches.name, branch)));
    if (!b || b.build.status !== "ready" || !b.build.signedManifest) {
      return void fail(reply, req, 404, "no_build", "Nothing to download on this branch yet.");
    }
    if (b.branch.passwordHash) {
      const given = req.headers["x-branch-password"];
      if (typeof given !== "string" || !(await verifyArgon2(b.branch.passwordHash, given))) {
        return void fail(
          reply,
          req,
          403,
          "branch_password",
          "This branch needs the right password.",
        );
      }
    }
    return b.build;
  }

  const defaultBuildSize = sql<number | null>`(
    select ${schema.builds.totalSize} from ${schema.branches}
    join ${schema.builds} on ${schema.builds.id} = ${schema.branches.buildId}
    where ${schema.branches.appId} = ${schema.apps.id} and ${schema.branches.name} = 'default'
  )`;
  const card = {
    app_id: schema.apps.id,
    name: schema.apps.name,
    developer: schema.developers.name,
    tags: schema.apps.tags,
    description: schema.apps.description,
    size: defaultBuildSize,
  };

  return async (app: FastifyInstance) => {
    const r = app.withTypeProvider<ZodTypeProvider>();

    r.get(
      "/store/apps",
      {
        schema: {
          querystring: z.object({ page: z.coerce.number().int().min(1).max(100).default(1) }),
        },
      },
      async (req) => {
        const rows = await db
          .select({ ...card, created_at: schema.apps.createdAt })
          .from(schema.apps)
          .innerJoin(schema.developers, eq(schema.developers.id, schema.apps.developerId))
          .where(eq(schema.apps.status, "live"))
          .orderBy(desc(schema.apps.createdAt))
          .limit(PAGE_SIZE + 1)
          .offset((req.query.page - 1) * PAGE_SIZE);
        return {
          apps: rows
            .slice(0, PAGE_SIZE)
            .map((a) => ({ ...a, description: a.description.slice(0, 200) })),
          next_page: rows.length > PAGE_SIZE ? req.query.page + 1 : null,
        };
      },
    );

    r.get(
      "/store/apps/:appId",
      { schema: { params: z.object({ appId: AppId }) } },
      async (req, reply) => {
        const [a] = await db
          .select(card)
          .from(schema.apps)
          .innerJoin(schema.developers, eq(schema.developers.id, schema.apps.developerId))
          .where(and(eq(schema.apps.id, req.params.appId), eq(schema.apps.status, "live")));
        if (!a)
          return reply
            .status(404)
            .send({ error: { code: "not_found", message: "No such game.", request_id: req.id } });
        return a;
      },
    );

    r.post(
      "/library/:appId",
      { preHandler: requireAuth, schema: { params: z.object({ appId: AppId }) } },
      async (req, reply) => {
        const [a] = await db
          .select({ id: schema.apps.id })
          .from(schema.apps)
          .where(and(eq(schema.apps.id, req.params.appId), eq(schema.apps.status, "live")));
        if (!a)
          return reply
            .status(404)
            .send({ error: { code: "not_found", message: "No such game.", request_id: req.id } });
        // Milestone 1: every game is free. Paid games will create entitlements only from a verified payment.
        await db
          .insert(schema.entitlements)
          .values({ userId: req.auth!.userId, appId: a.id, source: "free" })
          .onConflictDoUpdate({
            target: [schema.entitlements.userId, schema.entitlements.appId],
            set: { revokedAt: null },
            where: eq(schema.entitlements.source, "free"),
          });
        return reply.status(201).send({ app_id: a.id, owned: true });
      },
    );

    r.get(
      "/library/:appId/download",
      {
        preHandler: requireAuth,
        schema: { params: z.object({ appId: AppId }), querystring: BranchQuery },
      },
      async (req, reply) => {
        const build = await downloadableBuild(req, reply, req.params.appId, req.query.branch);
        if (!build) return;
        // The client checks this signature with its built-in key before trusting anything in the manifest.
        return {
          build_id: build.id,
          signed_manifest: build.signedManifest!,
          signature: build.manifestSignature!,
        };
      },
    );

    r.post(
      "/library/:appId/chunk-urls",
      {
        preHandler: requireAuth,
        schema: {
          params: z.object({ appId: AppId }),
          querystring: BranchQuery,
          body: z.object({ build_id: z.string(), hashes: z.array(ChunkHash).min(1).max(1000) }),
        },
      },
      async (req, reply) => {
        const build = await downloadableBuild(req, reply, req.params.appId, req.query.branch);
        if (!build) return;
        if (build.id !== req.body.build_id) {
          return fail(
            reply,
            req,
            409,
            "build_changed",
            "A newer build is out. Fetch the manifest again.",
          );
        }
        const hashes = [...new Set(req.body.hashes)];
        const inBuild = await db
          .select({ hash: schema.buildChunks.chunkHash })
          .from(schema.buildChunks)
          .where(
            and(
              eq(schema.buildChunks.buildId, build.id),
              inArray(schema.buildChunks.chunkHash, hashes),
            ),
          );
        if (inBuild.length !== hashes.length)
          return fail(reply, req, 400, "unknown_chunk", "Some chunks aren't in this build.");
        const urls = Object.fromEntries(
          await Promise.all(
            hashes.map(
              async (h) => [h, await storage.downloadUrl(chunkKey(build.appId, h))] as const,
            ),
          ),
        );
        return { urls };
      },
    );

    r.get("/library", { preHandler: requireAuth }, async (req) => {
      return db
        .select(card)
        .from(schema.entitlements)
        .innerJoin(schema.apps, eq(schema.apps.id, schema.entitlements.appId))
        .innerJoin(schema.developers, eq(schema.developers.id, schema.apps.developerId))
        .where(
          and(
            eq(schema.entitlements.userId, req.auth!.userId),
            isNull(schema.entitlements.revokedAt),
          ),
        )
        .orderBy(schema.apps.name);
    });
  };
}
