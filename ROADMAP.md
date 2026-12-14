# Emberdock Roadmap

Emberdock is a PC game store and launcher. Developers upload and sell their games, and players buy, download, update and play them in the Emberdock client.

Tick items off as they ship. **Bold** items block a launch with real money.

---

## Phase 0: Decisions (before writing code)

- [ ] **Pick how payments and tax work**
  - Option A: Stripe Connect. You collect payments, pay developers out, and handle sales tax and VAT yourself (Stripe Tax helps with the tax part).
  - Option B: a merchant of record such as Paddle or Lemon Squeezy. They handle tax and fraud for you. First confirm they allow a marketplace that sells _other people's_ games.
- [ ] **Set up a legal entity** (an LLC or similar) and a business bank account
- [ ] Choose the revenue split (for comparison: Steam takes 30%, Epic takes 12%, and on itch.io the developer chooses)
- [ ] **Write the developer distribution agreement**: who owns what, payouts, refunds, takedowns
- [ ] **Write the terms of service, privacy policy and refund policy** for players
- [ ] Write content rules: what's allowed and how age ratings work
- [ ] Lock in the tech stack (recommendation below)

### Recommended stack

| Part                           | Choice                       | Why                                                                       |
| ------------------------------ | ---------------------------- | ------------------------------------------------------------------------- |
| API                            | Node + TypeScript (Fastify)  | Matches the web skills you already have                                   |
| Database                       | PostgreSQL                   | Orders and entitlements need real transactions                            |
| Website (store and dev portal) | Next.js                      | Server rendering gives store pages good SEO                               |
| Desktop client                 | Tauri (Rust core, web UI)    | Small, light binary; Rust does the downloading and file hashing           |
| Build storage and downloads    | Cloudflare R2 + CDN          | You already use Cloudflare, and download bandwidth is where costs pile up |
| Upload tool                    | Small CLI (`emberdock push`) | Developers can upload builds from CI, like steamcmd                       |

---

## Phase 1: Foundation

- [ ] Set up the repo layout: `/api` `/web` `/client` `/cli` `/sdk` `/docs`
- [ ] CI: lint, tests, dependency audit and secret scanning on every push
- [ ] Separate dev, staging and production environments; keep secrets only in env vars, never in git
- [ ] Database schema: `users`, `developers`, `apps`, `builds`, `build_files`, `prices`, `orders`, `entitlements`, `reviews`, `audit_log`
- [ ] Accounts: email and password hashed with argon2, email verification, password reset links that expire
- [ ] 2FA (TOTP), secure session cookies, CSRF protection, rate limiting on login
- [ ] Developer accounts: a separate role with its own permissions
- [ ] Admin panel for staff only (2FA required, every action logged)

## Phase 2: One free game, start to finish ⭐ START HERE

Get a single free game from a developer's upload to a player's screen before any money is involved.

- [ ] A developer creates an app and gets an app ID
- [ ] `emberdock push` uploads a build: it splits files into chunks, hashes them, writes a signed manifest and uploads to R2
- [ ] Basic store page: title, description, screenshots, "Add to library" button
- [ ] Adding to the library creates an entitlement (decided on the server, never by the client)
- [ ] Client: sign in, view library, download, check every chunk's hash, install, launch, uninstall
- [ ] Client: install to any folder, pause/resume downloads, verify/repair an install
- [ ] Downloads go through short-lived signed URLs that only work for accounts that own the game

## Phase 3: Paid games

- [ ] Checkout (payment provider in test mode first)
- [ ] **The server sets and checks every price**; prices sent by the client are ignored
- [ ] Payment webhooks (verify their signatures) create entitlements and receipts
- [ ] **Refunds** (for example, within 14 days and under 2 hours played, like Steam), which also remove the entitlement
- [ ] **Developer payouts and tax forms** (W-9/W-8BEN, or whatever the payment provider requires)
- [ ] Regional pricing and currencies
- [ ] Sales and discounts with start and end dates
- [ ] Gift purchases
- [ ] Fraud checks: chargeback handling, velocity limits

## Phase 4: Developer portal

- [ ] Store page editor: media, trailer, tags, system requirements, languages
- [ ] Build branches: `default`, `beta`, password-protected test branches
- [ ] Set which build is live, and roll back with one click
- [ ] Generate and manage game keys
- [ ] Sales and download analytics, wishlist counts
- [ ] Payouts dashboard
- [ ] Submit for review, then publish (see Phase 5)

## Phase 5: Trust and safety

- [ ] **Scan every uploaded build for malware**
- [ ] **Manual review queue before a game goes live**
- [ ] Age ratings (IARC or your own questionnaire)
- [ ] Player report button on games, reviews and profiles
- [ ] DMCA and takedown process
- [ ] Ban tools for players and developers, with an audit trail

## Phase 6: Client polish

- [ ] Delta patching (download only changed chunks)
- [ ] Download queue, bandwidth limit, scheduled downloads
- [ ] Auto-updating client with signed updates
- [ ] Offline mode for games you own
- [ ] Cloud saves (through the SDK)
- [ ] Keep older builds so players can roll back after a bad update
- [ ] Controller-friendly fullscreen mode
- [ ] Lightweight while games run: minimal CPU and RAM

## Phase 7: SDK and community

- [ ] SDK for Unity, Unreal and Godot, plus a C API: entitlement check, achievements, cloud saves, stats
- [ ] Owner-only reviews, with playtime shown
- [ ] Wishlist with sale alerts
- [ ] Friends list, presence ("playing X"), chat
- [ ] Achievements and profiles
- [ ] News and patch notes for games you own
- [ ] Mod/workshop support (later)

## Phase 8: Launch

- [ ] **Full security review against the checklist below**, with a report
- [ ] Load test downloads and checkout
- [ ] Closed beta with 3 to 5 indie developers and real games
- [ ] **Have a lawyer review the agreements and ToS**
- [ ] Status page and support inbox
- [ ] Public launch

---

## Security checklist (applies to every phase)

- [ ] Authentication wherever it's needed
- [ ] API keys hidden
- [ ] Database locked down
- [ ] HTTPS enforced
- [ ] Every password hashed
- [ ] Server-side validation on all forms
- [ ] XSS blocked
- [ ] Suspicious activity logged
- [ ] Admin locked down
- [ ] Parameterized queries only
- [ ] All environment variables checked
- [ ] Rate limiting
- [ ] CORS restricted
- [ ] Security headers set
- [ ] Session cookies secure
- [ ] CSRF protection
- [ ] Password reset links expire
- [ ] File uploads limited by type and size (builds: size limit plus malware scan)
- [ ] Prices verified on the server
- [ ] Debug mode off in production
- [ ] Vulnerable dependencies updated; unused packages removed
- [ ] Checked for exposed files
- [ ] Git history scanned for leaked secrets; any leaked keys revoked and replaced
- [ ] Every fix tested, with a report
