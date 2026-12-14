# Emberdock

A PC game store and launcher. Developers upload and sell their games; players buy, download, update and play them in one lightweight client.

> **Status:** Milestone 1 done: upload, store, accounts and the desktop client work end to end with free games. See [TODO.md](TODO.md) and the [security report](docs/security-report-m1.md).

## What it will do

- **For players:** a store, a library with shelves and a "what's new" feed, fast downloads with every file checked, cloud saves, playtime and achievements, owner-only reviews, refunds.
- **For developers:** a CLI to upload builds (`emberdock push`), a store page editor, build branches with one-click rollback, analytics and payouts.

## Planned stack

| Part                           | Tech                                    |
| ------------------------------ | --------------------------------------- |
| API                            | Node + TypeScript (Fastify), PostgreSQL |
| Web store and developer portal | Next.js                                 |
| Desktop client                 | Tauri (Rust core, web UI)               |
| Build storage and downloads    | Cloudflare R2 + CDN                     |
| Upload tool                    | `emberdock` CLI                         |

## Repo layout (planned)

```
api/       backend API
web/       store website and developer portal
client/    Tauri desktop client
cli/       developer upload tool
packages/  shared types and validation
docs/      design notes and security reports
```

## Local setup

Needs Node 22+, pnpm 10 and Docker.

```bash
pnpm install
cp .env.example .env        # then fill in your own values
pnpm dev:services           # starts Postgres on 127.0.0.1:5432
pnpm --filter @emberdock/api dev   # API on http://localhost:3000 (runs migrations on start)
pnpm --filter @emberdock/web dev   # store on http://localhost:3001
cd client && pnpm tauri dev        # desktop client (needs Rust; on Linux, the WebKitGTK dev packages)
pnpm lint && pnpm typecheck && pnpm test
pnpm e2e                           # full flow incl. the Rust installer (needs Rust)
```

### Protecting `main`

In GitHub: **Settings → Rules → Rulesets → New branch ruleset** targeting `main`. Turn on
"Require a pull request before merging" and "Require status checks to pass" (pick the `check`
and `secrets` jobs), and block force pushes.

The repo is public, so also turn on **Settings → Advanced Security → Secret scanning** and
**Push protection**: GitHub then blocks pushes that contain keys or tokens.

Use `localhost` (not `127.0.0.1`) for both in the browser: the store and API must be the same
site for the login cookie to be sent. In production that means e.g. `store.example.com` and
`api.example.com`. `NEXT_PUBLIC_API_URL` is baked in when the site is built.

## Docs

- [TODO.md](TODO.md): Milestone 1, what to build first
- [ROADMAP.md](ROADMAP.md): every phase through launch, plus the security checklist
- [docs/DEVELOPERS.md](docs/DEVELOPERS.md): draft guide for game developers (CLI, build API, webhooks, SDK)
