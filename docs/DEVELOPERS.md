# Emberdock for Developers

> **Draft.** This describes the API we are building, not one that is live. Names and shapes can still change before v1 ships. Each section says which milestone it lands in.

Emberdock is a PC game store. You upload builds with the `emberdock` CLI (or the API it uses), set up a store page, and players download your game through the Emberdock client.

- [Concepts](#concepts)
- [Accounts and API tokens](#accounts-and-api-tokens)
- [Uploading builds with the CLI](#uploading-builds-with-the-cli)
- [Build manifest](#build-manifest)
- [REST API](#rest-api)
- [Errors and rate limits](#errors-and-rate-limits)
- [Webhooks](#webhooks)
- [Game SDK](#game-sdk)
- [Store page assets](#store-page-assets)
- [Rules for builds](#rules-for-builds)

---

## Concepts

| Term            | Meaning                                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **App**         | One game (or demo, or DLC) on Emberdock. Has an `app_id` like `app_7Kq2mX`.                                                                  |
| **Build**       | One uploaded version of an app's files. Immutable once finished.                                                                             |
| **Branch**      | A named pointer to a build. `default` is what players get; you can add `beta` or password-protected test branches.                           |
| **Chunk**       | A piece of a file, up to 1 MiB, named by its SHA-256 hash. Chunks shared between builds upload only once, so patches only send what changed. |
| **Manifest**    | The list of files in a build and the chunks that make each one. Emberdock signs it; the client refuses anything that doesn't match.          |
| **Entitlement** | A record that a player owns an app. Created by a purchase, a key or "add to library" for free games.                                         |

## Accounts and API tokens

_Milestone 1_

- Sign up, verify your email, then create a developer profile (`POST /v1/developer` with `{ "studio_name": "..." }`).
- Developer accounts must turn on two-factor authentication before any developer route works.
- In the developer portal, create an **API token** for CI or scripts. Each token:
  - is limited to the apps and permissions you pick (`builds:write`, `branches:write`, `apps:read`)
  - is shown **once**: store it in your CI's secret store, never in your repo
  - can be revoked at any time, and expires after at most 1 year
- Send it as `Authorization: Bearer edk_...` on every request.
- Manage tokens with `POST /v1/developer/tokens` (`{ "name", "scopes", "app_ids"?, "expires_in_days"? }`), `GET /v1/developer/tokens` and `DELETE /v1/developer/tokens/{id}`. Tokens can only be created while logged in, never with another token.
- On your own machine, `emberdock login` signs in with your email, password and 2FA code instead, and saves the session to `~/.config/emberdock/credentials.json` (readable only by you).

If a token leaks, revoke it in the portal right away and create a new one.

## Uploading builds with the CLI

_Milestone 1_

```bash
emberdock login                                   # email, password and 2FA code
emberdock push app_7Kq2mX ./build --branch beta   # upload a folder as a new build
emberdock builds list app_7Kq2mX                  # see builds and their status
emberdock branch set app_7Kq2mX default bld_9fT3  # make a build live
```

In CI, set `EMBERDOCK_TOKEN` instead of running `login`:

```yaml
- run: npx @emberdock/cli push app_7Kq2mX ./build --branch beta
  env:
    EMBERDOCK_TOKEN: ${{ secrets.EMBERDOCK_TOKEN }}
```

`push` splits your files into chunks, uploads only the chunks Emberdock doesn't already have, sends the manifest, and waits for the build to be processed.

A build's status goes through:
`uploading` → `pending_review` (first build of a new app only) → `ready`, or `rejected` with a reason. Later builds of an approved app go straight to `ready`. When the first build is approved, it becomes the `default` branch automatically.

## Build manifest

_Milestone 1_

The CLI writes this for you. You only need it if you upload through the API yourself.

```json
{
  "format": 1,
  "launch": { "windows": "Saltwind.exe", "args": [] },
  "files": [
    {
      "path": "Saltwind.exe",
      "size": 1830400,
      "chunks": ["9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "..."]
    },
    {
      "path": "data/level1.pak",
      "size": 524288,
      "chunks": ["60303ae22b998861bce3b28f33eec1be758a213c86c93c076dbe9f558c11c752"]
    }
  ]
}
```

Rules, checked on upload and again by the client before installing:

- `path` uses `/` only and stays inside the install folder: no leading `/`, no `..` or `.` parts, no `\` or `:`, no empty parts, no Windows device names (`CON`, `NUL`, `COM1`, ...), no trailing dots or spaces.
- Every chunk except a file's last is exactly 1 MiB (1,048,576 bytes).
- `launch.windows` must be one of the listed files.

## REST API

_Milestone 1. Base URL `https://api.emberdock.example/v1` (placeholder until we have a domain)._ JSON in and out, HTTPS only.

### Builds

| Method & path                                | What it does                                                                                                                | Permission     |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `POST /apps/{app_id}/builds`                 | Start a new build. Returns `{ "build_id": "bld_..." }`.                                                                     | `builds:write` |
| `POST /builds/{build_id}/chunks/missing`     | Send `{ "hashes": [...] }` (up to 1,000 per call); get back the ones Emberdock doesn't have.                                | `builds:write` |
| `POST /builds/{build_id}/chunks/upload-urls` | Send `{ "hashes": [...] }`; get a short-lived (15 min) upload URL for each. `PUT` the raw chunk bytes to it.                | `builds:write` |
| `POST /builds/{build_id}/manifest`           | Send the manifest. Emberdock checks every chunk exists and matches its hash, then signs the manifest and starts processing. | `builds:write` |
| `GET /builds/{build_id}`                     | Status, size, and a rejection reason if there is one.                                                                       | `apps:read`    |
| `GET /apps/{app_id}/builds`                  | List builds, newest first. Paginated with `?cursor=`.                                                                       | `apps:read`    |

### Apps

| Method & path      | What it does                                                          | Permission  |
| ------------------ | --------------------------------------------------------------------- | ----------- |
| `POST /apps`       | Send `{ "name" }`; returns `{ "app_id" }`. Logged-in developers only. | session     |
| `GET /apps`        | Your apps (only the ones the token may see).                          | `apps:read` |
| `GET /signing-key` | The Ed25519 public key that signs manifests. Public.                  | none        |

### Branches

| Method & path                        | What it does                                                                                                                | Permission       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `GET /apps/{app_id}/branches`        | List branches and the build each points to.                                                                                 | `apps:read`      |
| `PUT /apps/{app_id}/branches/{name}` | Send `{ "build_id": "bld_...", "password": null }` to point a branch at a build. Rolling back = pointing at an older build. | `branches:write` |

## Errors and rate limits

Every error looks like this, with a matching HTTP status:

```json
{
  "error": {
    "code": "chunk_hash_mismatch",
    "message": "Chunk 60303ae2... does not match its hash.",
    "request_id": "req_4hT..."
  }
}
```

Include `request_id` when you contact support.

Requests are rate limited per token. Each response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` headers. A `429` means wait until the reset time, then retry.

## Webhooks

_Phase 3 (paid games)_

Emberdock can `POST` events to your server: `purchase.completed`, `refund.completed`, `build.ready`, `build.rejected`.

Each request has an `Emberdock-Signature` header: `t=<unix time>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" using your webhook secret>`.

**Always verify it before trusting the event:**

1. Compute the HMAC over the _raw_ request body, not re-serialized JSON.
2. Compare with a constant-time compare.
3. Reject if `t` is more than 5 minutes old (stops replayed requests).
4. Use the event's `id` to ignore duplicates; we retry on failure.

## Game SDK

_Phase 7. Not built yet; this is the plan so you can design for it._

A small C library with wrappers for Unity, Unreal and Godot:

| Call                                                   | Purpose                                          |
| ------------------------------------------------------ | ------------------------------------------------ |
| `edk_init(app_id)`                                     | Connect to the running Emberdock client.         |
| `edk_owns_app(app_id)`                                 | Check the player owns the game or a DLC.         |
| `edk_unlock_achievement("STORM_CHASER")`               | Unlock an achievement you defined in the portal. |
| `edk_set_stat("fish_caught", 42)`                      | Update a stat.                                   |
| `edk_cloud_write(name, data)` / `edk_cloud_read(name)` | Cloud saves, synced by the client.               |

Games run DRM-free; ownership checks are optional and for unlocking online features or DLC.

## Store page assets

_Milestone 1 (basic), Phase 4 (full editor)_

| Asset                      | Size                                | Format                    |
| -------------------------- | ----------------------------------- | ------------------------- |
| Header / banner            | 1920×620                            | PNG or JPG, under 5 MB    |
| Library capsule (vertical) | 600×900                             | PNG or JPG                |
| Screenshots                | at least 1920×1080, 5 to 20 of them | PNG or JPG                |
| Trailer                    | 1080p                               | MP4 (H.264), under 500 MB |

Descriptions are plain text with basic formatting (no raw HTML).

## Rules for builds

- Every build is scanned for malware. The first build of a new app is reviewed by a person before it goes live.
- No installers, launchers or updaters of your own inside the build: Emberdock installs and updates the files.
- Build size limit: [TBD] GB per build during beta.
- Revenue share, payouts and tax forms: [TBD], see the developer agreement once published.
