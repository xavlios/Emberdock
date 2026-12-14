# Emberdock TODO: Milestone 1

**Goal:** a developer uploads a free game with the CLI, it shows up in the store, and a player adds it to their library, downloads it, checks the files and launches it from the Emberdock client.

No payments in this milestone. See [ROADMAP.md](ROADMAP.md) for everything after it.
Work top to bottom; each block depends on the one before it.

---

## 0. Repo setup

- [x] Monorepo with pnpm workspaces (`api/`, `web/`, `client/`, `cli/`, `packages/*`; each folder appears when its block starts)
- [x] `packages/shared` with `isSafeRelativePath` (manifest path check) and its tests
- [x] TypeScript strict mode, ESLint (type-aware rules), Prettier
- [x] `docker-compose.yml` for local Postgres (bound to 127.0.0.1)
- [x] `.env.example`; real `.env` files stay git-ignored
- [x] Build storage for dev: a Cloudflare R2 dev bucket with a token scoped to that bucket (replaces MinIO)
- [x] GitHub Actions: lint, format, typecheck, test, `pnpm audit`, and `gitleaks` over the full history
- [x] Dependabot for npm and GitHub Actions
- [x] `docs/DEVELOPERS.md`: draft API guide for game developers
- [ ] Protect `main`: PRs only, CI must pass (GitHub settings, see README)
- [ ] Turn on GitHub secret scanning and push protection (free for public repos)

## 1. API foundation (`api/`, Fastify + Postgres)

- [x] Fastify 5 with zod validation on routes (`@fastify/type-provider-zod`); env vars validated at boot (`src/env.ts`)
- [x] Drizzle ORM + drizzle-kit migrations (`api/drizzle/`); queries are parameterized by the query builder
- [x] Tables: `users`, `sessions`, `developers`, `apps`, `builds`, `build_chunks`, `entitlements`, `audit_log`
- [x] Security headers (`@fastify/helmet`, incl. HSTS), CORS limited to `CORS_ORIGINS`; TLS terminates at the proxy
- [x] Rate limiting per IP, unknown routes included (stricter limits on auth routes come in block 2)
- [x] Structured logs with auth headers redacted; every 401/403/429 is written to `audit_log`
- [x] `/health` endpoint (checks the database, 503 if it's down)
- [x] Tests run real migrations on in-memory Postgres (PGlite), no Docker needed

## 2. Accounts

- [x] Sign up and log in with email and password; passwords hashed with argon2id; signup never reveals whether an email has an account
- [x] Email verification (one-time links, 24 h)
- [x] Sessions: httpOnly, SameSite=Lax cookies (Secure in production) for the web; Bearer tokens for the desktop client and CLI. Only a SHA-256 of each token is stored, and a cookie token can't be used as a Bearer token or the reverse. (One revocable opaque token per device instead of an access/refresh pair: every request checks it on the server anyway.)
- [x] CSRF protection: state-changing requests without a Bearer token must come from an allowed origin
- [x] Password reset links that work once and expire after 30 minutes; a reset logs out every session
- [x] 2FA (TOTP), secrets AES-256-GCM encrypted at rest; required for developer and admin roles
- [x] Roles: `player`, `developer`, `admin`, checked on the server (`requireRole`)
- [x] Login and other auth routes limited to 10 requests a minute per IP
- [x] Tests: rate limit, expired and reused links, CSRF, cookie/Bearer separation, 2FA, role gate
- [ ] Later: resend verification email, change password, turn 2FA off, recovery codes

## 3. Developer upload (`cli/` + API)

- [x] `POST /v1/developer` creates a developer profile (verified email required; 2FA before use)
- [x] API tokens: scoped (`apps:read`, `builds:write`, `branches:write`), optionally limited to some apps, shown once, hashed, expiring, revocable
- [x] `POST /v1/apps`: a developer creates an app and gets an app ID
- [x] `emberdock login` / `logout` / `apps` / `push` / `builds` / `branch`; `EMBERDOCK_TOKEN` for CI; credentials file is owner-only
- [x] The CLI splits files into 1 MiB chunks, hashes each with SHA-256, and builds the manifest (shared schema in `packages/shared`)
- [x] Upload URLs only for missing chunks; each URL is signed with the chunk's SHA-256 so storage rejects other bytes; chunks are stored per app
- [x] The server checks every path, size and chunk, then signs the manifest (Ed25519) over the exact JSON it stores
- [x] Size limit (`MAX_BUILD_BYTES`); paths that escape the install folder, symlinks and Windows-reserved names are refused
- [x] Branches: point a branch at a ready build (optional password); first approved build becomes `default`
- [x] First build of a new app goes to `pending_review`; admins approve or reject (`POST /v1/admin/builds/{id}/review`). Malware scanning comes in Phase 5.

## 4. Store page (`web/`, Next.js)

- [x] API: `GET /v1/store/apps`, `GET /v1/store/apps/{id}` (live games only), `POST /v1/library/{id}`, `GET /v1/library`, `PATCH /v1/apps/{id}` (name, description, tags)
- [x] Store home (newest games) and game page laid out like the mockup (artwork is a colour tile until Phase 4)
- [x] "Add to library" for free games, which creates an entitlement on the server
- [x] Descriptions are plain text rendered escaped by React; nothing from developers is rendered as HTML (checked: a `<script>` in a description comes out as text)
- [x] Login (with 2FA step), sign-up, email confirmation (button press, so email scanners can't burn the link), password reset, library page
- [x] Security headers: CSP, HSTS, nosniff, referrer and permissions policies; `?next=` redirects only to same-site paths
- [ ] Store images (header, capsule, screenshots) with type and size checks: moved to Phase 4 with the store page editor
- [ ] CSP nonces instead of `'unsafe-inline'` scripts (before payments go live)

## 5. Desktop client (`client/`, Tauri 2)

- [x] API: `GET /v1/library/{id}/download` (signed manifest, owners only, branch passwords) and `POST /v1/library/{id}/chunk-urls` (15-minute links, only for chunks in that build)
- [x] `client/core` Rust crate: verifies the Ed25519 signature over the exact signed bytes before trusting anything, re-checks every path (same rules as `packages/shared`), refuses symlinks inside the install folder, checks every chunk's size and SHA-256, writes via temp file + rename, resumes and patches by skipping files that already match, removes files dropped by an update, cancels cleanly. Tested, including a signature made by the Node API.
- [x] Tauri app shell matching the mockup: top nav (Store / Library / Downloads), game list on the left, bottom status bar
- [x] Log in and keep the session token in the OS keychain (Windows Credential Manager, macOS Keychain, Secret Service), not in files
- [x] **Library home:** Recently played and All games shelves (What's new and custom shelves need a news API: later)
- [x] **Game page:** banner, play bar (Install / Play / progress / Cancel), play time, size, Update/repair, Uninstall
- [x] **Downloads:** progress for each download, cancel
- [x] Release builds must have the signing key baked in (`EMBERDOCK_SIGNING_KEY`); only debug builds fetch it from the API
- [x] Launch the game's exe from its install folder; playtime tracked from start to exit
- [x] Uninstall removes only the files Emberdock installed; saves and mods the player added stay
- [x] The window has no network or disk permissions of its own (`core:default` only, strict CSP); everything goes through our Rust commands
- [x] The **Store** tab opens the web store in the browser
- [x] CI builds the client on Linux: rustfmt, clippy (warnings are errors), Rust tests
- [ ] Choose the install folder (currently the app's data folder); Friends tab; Windows installer signing

## 6. Done means

- [x] One test game goes through every step with the real code: CLI upload → review → store → add to library → Rust download + verify → patch → refused for non-owners, wrong keys and tampered chunks (`pnpm e2e`, runs in CI)
- [x] CI green, no secrets in git history, `pnpm audit` and `cargo audit` clean
- [x] Security checklist reviewed for everything built so far: [`docs/security-report-m1.md`](docs/security-report-m1.md)

---

## Design reference

Screens: Library home, Game page, Store page, Downloads.
Colors: background `#111113`, panels `#18181B`, sidebar `#0E0E10`, text `#EDE8E3`, muted text `#A39E98`, ember accent `#FF7A3D`, success green `#5CC08A`.
Fonts: Space Grotesk (headings) and Inter (body).
