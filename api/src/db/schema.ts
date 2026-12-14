import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const userRole = pgEnum("user_role", ["player", "developer", "admin"]);
export const appStatus = pgEnum("app_status", ["draft", "pending_review", "live", "removed"]);
export const buildStatus = pgEnum("build_status", [
  "uploading",
  "processing",
  "pending_review",
  "ready",
  "rejected",
]);
export const entitlementSource = pgEnum("entitlement_source", ["free", "purchase", "key", "admin"]);

export const users = pgTable(
  "users",
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull(),
    passwordHash: text("password_hash").notNull(), // argon2id, never plain text
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    role: userRole().notNull().default("player"),
    // TOTP secrets are AES-256-GCM encrypted with TOTP_ENCRYPTION_KEY, never stored plain.
    totpSecret: text("totp_secret"),
    totpPendingSecret: text("totp_pending_secret"),
    createdAt: createdAt(),
  },
  // Case-insensitive uniqueness, so Bob@x.com and bob@x.com are one account.
  (t) => [uniqueIndex("users_email_lower_idx").on(sql`lower(${t.email})`)],
);

export const sessionKind = pgEnum("session_kind", ["web", "device"]);
export const authTokenPurpose = pgEnum("auth_token_purpose", ["verify_email", "reset_password"]);

export const sessions = pgTable("sessions", {
  // SHA-256 of the session token. The raw token only ever lives in the user's cookie.
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  // web = httpOnly cookie (CSRF-checked); device = Bearer token for the desktop client and CLI.
  kind: sessionKind().notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ip: text(),
  userAgent: text("user_agent"),
});

// One-time links sent by email. Only the SHA-256 is stored; each works once and expires.
export const authTokens = pgTable("auth_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  purpose: authTokenPurpose().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

export const developers = pgTable("developers", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  ownerUserId: uuid("owner_user_id")
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
});

export const apps = pgTable("apps", {
  id: text().primaryKey(), // public id, e.g. app_7Kq2mX
  developerId: uuid("developer_id")
    .notNull()
    .references(() => developers.id),
  name: text().notNull(),
  // Plain text only; the store renders it escaped, never as HTML.
  description: text().notNull().default(""),
  tags: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  status: appStatus().notNull().default("draft"),
  createdAt: createdAt(),
});

export const builds = pgTable("builds", {
  id: text().primaryKey(), // public id, e.g. bld_9fT3
  appId: text("app_id")
    .notNull()
    .references(() => apps.id),
  status: buildStatus().notNull().default("uploading"),
  manifest: jsonb(),
  // The exact JSON string that was signed (jsonb would reorder keys and break the signature).
  signedManifest: text("signed_manifest"),
  manifestSignature: text("manifest_signature"),
  totalSize: bigint("total_size", { mode: "number" }),
  rejectionReason: text("rejection_reason"),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
});

export const buildChunks = pgTable(
  "build_chunks",
  {
    buildId: text("build_id")
      .notNull()
      .references(() => builds.id, { onDelete: "cascade" }),
    chunkHash: text("chunk_hash").notNull(), // SHA-256 hex; the object key in storage
    size: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.buildId, t.chunkHash] })],
);

export const branches = pgTable(
  "branches",
  {
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    name: text().notNull(),
    buildId: text("build_id")
      .notNull()
      .references(() => builds.id),
    passwordHash: text("password_hash"), // argon2id; null = no password
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.name] })],
);

export const apiTokenScope = pgEnum("api_token_scope", [
  "apps:read",
  "builds:write",
  "branches:write",
]);

export const apiTokens = pgTable("api_tokens", {
  id: uuid().primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(), // SHA-256; the token itself is shown once
  developerId: uuid("developer_id")
    .notNull()
    .references(() => developers.id, { onDelete: "cascade" }),
  name: text().notNull(),
  scopes: apiTokenScope().array().notNull(),
  appIds: text("app_ids").array(), // null = every app of the developer
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export const entitlements = pgTable(
  "entitlements",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id),
    source: entitlementSource().notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }), // refunds revoke, never delete
  },
  (t) => [primaryKey({ columns: [t.userId, t.appId] })],
);

export const auditLog = pgTable("audit_log", {
  id: bigserial({ mode: "number" }).primaryKey(),
  at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  event: text().notNull(),
  // No foreign key: the log must outlive deleted users.
  userId: uuid("user_id"),
  ip: text(),
  method: text(),
  route: text(),
  status: integer(),
  requestId: text("request_id"),
});
