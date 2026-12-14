import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // Comma-separated list of origins allowed to call the API from a browser.
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  // Only set this when running behind a proxy you control (e.g. Cloudflare), or IPs can be spoofed.
  TRUST_PROXY: z.stringbool().default(false),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(100),
  // Base URL of the web store; used to build links in emails.
  APP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3001"),
  // 32 random bytes, base64. Encrypts TOTP secrets at rest. Generate: openssl rand -base64 32
  TOTP_ENCRYPTION_KEY: z
    .base64()
    .refine((k) => Buffer.from(k, "base64").length === 32, "must be 32 bytes, base64-encoded"),
  // smtp(s)://user:pass@host:port. Required in production; in dev, emails are printed to the log.
  SMTP_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.url({ protocol: /^smtps?$/ }).optional(),
  ),
  MAIL_FROM: z.string().default("Emberdock <no-reply@emberdock.example>"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Env = z.infer<typeof Env>;

const ProductionChecks = Env.refine((e) => e.NODE_ENV !== "production" || e.SMTP_URL, {
  path: ["SMTP_URL"],
  message: "required in production",
}).refine((e) => e.NODE_ENV !== "production" || e.APP_URL.startsWith("https://"), {
  path: ["APP_URL"],
  message: "must be https in production",
});

/** Parse and check every env var up front, so a bad config fails at boot, not mid-request. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = ProductionChecks.safeParse(source);
  if (!parsed.success) {
    // Print which vars are wrong, never their values (they may be secrets).
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid environment:\n  ${problems.join("\n  ")}`);
  }
  return parsed.data;
}
