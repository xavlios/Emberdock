import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { z } from "zod";
import { schema, type Db } from "../db/index.js";
import { requireAuth } from "../auth/plugin.js";

const AppId = z.string().regex(/^app_[0-9A-Za-z]{12}$/);
const PAGE_SIZE = 24;

/** Public store data plus the player's library. Only live apps are ever visible here. */
export function storeRoutes(db: Db) {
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
