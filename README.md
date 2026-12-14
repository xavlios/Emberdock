# Emberdock

A PC game store and launcher. Developers upload and sell their games; players buy, download, update and play them in one lightweight client.

> **Status:** planning. Nothing runnable yet. Start with [TODO.md](TODO.md).

## What it will do
- **For players:** a store, a library with shelves and a "what's new" feed, fast downloads with every file checked, cloud saves, playtime and achievements, owner-only reviews, refunds.
- **For developers:** a CLI to upload builds (`emberdock push`), a store page editor, build branches with one-click rollback, analytics and payouts.

## Planned stack
| Part | Tech |
|---|---|
| API | Node + TypeScript (Fastify), PostgreSQL |
| Web store and developer portal | Next.js |
| Desktop client | Tauri (Rust core, web UI) |
| Build storage and downloads | Cloudflare R2 + CDN |
| Upload tool | `emberdock` CLI |

## Repo layout (planned)
```
api/       backend API
web/       store website and developer portal
client/    Tauri desktop client
cli/       developer upload tool
packages/  shared types and validation
docs/      design notes and security reports
```

## Docs
- [TODO.md](TODO.md): Milestone 1, what to build first
- [ROADMAP.md](ROADMAP.md): every phase through launch, plus the security checklist
