# AuthTracker v2 — Design

Date: 2026-11-25
Status: draft, waiting for owner approval
Builds on: `docs/superpowers/specs/2026-10-31-authtracker-design.md` (v1). Everything in v1 still holds unless this document changes it.
Inputs: research `docs/research/2026-11-25-developer-credentials.md`, approved UI preview.

## Why

The owner is a developer building SaaS products. v1 stores one key per entry (provider + secret/public + key). In real work a provider has a *set* of credentials (Stripe: publishable, secret and webhook secret, each in test and live), keys expire silently, and it's easy to forget which account or project a key belongs to or where it is used. The owner also wants:
- AI coding tools (Claude Code and similar) to use AuthTracker through **MCP**, for free;
- the app on the **phone** with **sync** to the computer.

The guiding rule from the owner: **the UX must stay easy, not complex.**

## Goals

1. **Provider → many credentials**, each with a kind and an environment, as in the approved preview.
2. All Must-have and Should-have features from the research (listed below).
3. **MCP server** so an AI tool can search providers, keys and logins and write a project's `.env` file — **without the AI ever seeing a secret value**.
4. **Phone + sync**: the app runs on the owner's free **Cloudflare** account; phone and computer use the same address and the same data.
5. Move the owner's **existing data** (1 passkey, vault, 4 API keys, local SQLite in `data/`) to v2 and to Cloudflare without losing anything.

## Non-goals

- Storing passwords, TOTP seeds, or recovery codes themselves (only *where* recovery codes are kept).
- "Test this key" calls to providers, automatic rotation, teams or sharing, browser autofill, secret scanning.
- AI tools adding, editing or deleting vault data (MCP is read-only plus `.env` writing).
- A native app-store phone app. The installable web app (PWA) is the phone app.

## Anti-goals

- A secret value reaches an AI model's context, chat history, or a log.
- The UI becomes a form-heavy admin panel. Adding a key must stay "paste, check, save".
- Any step of the move to Cloudflare can lose or expose the 4 existing keys.

## Approaches considered

**Where the app lives (for phone + sync)**
- **Cloudflare free plan — picked by the owner.** Works anywhere, even with the computer off; deployment is already written (`wrangler.toml`, README). Cloudflare only stores ciphertext.
- Own computer + Tailscale to the phone. Data never leaves the computer, but the phone only works while the computer is on. Not picked.

**How much the AI may see — picked by the owner: option 1**
- **The AI never sees secret values.** It sees names, kinds, environments, last 4 characters, expiry, where-used notes and login info. `.env` files are written by the MCP program directly from the vault to disk.
- The AI may read secret values with permission. Not picked: secrets would end up in chat history and provider logs.

**How the MCP program gets in — agreed with the owner**
- **"Connect AI tool" access code + vault key in Windows Credential Manager — picked.** Created in Settings, read-only, revocable. A one-time setup command stores the code and the vault key in the OS credential store; the AI tool then starts the MCP program with nothing to type.
- Typing the vault password at each start: impossible, an MCP server has no prompt.
- Password in a config file: a copied file would expose every key.
- Driving the open browser tab: fragile, only works while the tab is open.

## Data model

Principle (from the research): **only the provider name stays readable on the server**; every other credential detail is inside the encrypted blob. Search over credential details happens on the device after unlock.

### Providers (new table `providers`)
| Column | Plain/encrypted | Notes |
|---|---|---|
| id, created_at, updated_at | plain | |
| name | plain | e.g. "Stripe". Used for sorting and for the MCP `list_providers` search. |
| meta | encrypted (`v1.` ciphertext of JSON) | `{ template, loginId, org, dashboardUrl, notes }` |

### Credentials (new table `credentials_v2`; name is the builder's call, the WebAuthn table is already called `credentials`)
| Column | Plain/encrypted | Notes |
|---|---|---|
| id, provider_id, created_at, updated_at | plain | `provider_id` references providers; delete provider → delete its credentials (with a confirm). |
| data | encrypted (`v1.` ciphertext of JSON) | see below |

Encrypted credential JSON:
```
{ label, kind, env, value, envName, usedIn, notes, expires (YYYY-MM-DD or ""),
  rotated (YYYY-MM-DD or ""), previous: null | { value, replacedOn, deleteBy } }
```
- **kind**: `publishable`, `secret`, `restricted`, `webhook`, `clientId`, `clientSecret`, `token`, `accessKeyId`, `connection`, `privateKey`, `projectId`, `other`. *Public kinds* (shown in full, copyable, visible to the AI): `publishable`, `clientId`, `accessKeyId`, `projectId`. All others are secret: never rendered, only last 4 characters shown.
- **env**: `live`, `test`, `prod`, `staging`, `dev`, `none`. Colors as in the preview (live/prod red, test amber, dev blue, staging purple).
- **value** size cap: 16 KB (fits PEM keys and service-account JSON).
- The ciphertext format and crypto are unchanged from v1 (`src/web/vault.ts`).

### Logins (existing `accounts` table, extended; stays plaintext as in v1)
New columns: `methods` (JSON list, more than one allowed; replaces the single `method`, migrated), `tfa` (`app`, `sms`, `passkey`, `key`, `none`, `unknown`), `recovery_location` (free text — *where*, never the codes), `workspace`, `billing`. CSV export/import gains these columns (old 4-column CSV files still import).

### AI access codes (new table `access_tokens`)
`id, label, token_hash (SHA-256, like sessions), created_at, last_used_at, revoked_at`. The token itself is shown once at creation.

## Features

### Keys tab (as in the approved preview)
- **Provider list**: search (provider name plus, after unlock, labels / used-in / .env names), "Add provider", provider rows with avatar, item count, linked login email, env chips.
- **Needs attention** box at the top: credentials expired or expiring within 30 days, and old keys waiting to be deleted. Computed on the device.
- **Provider page**: login (email + methods, tappable to the login), account/project, dashboard link; env filter (All / each env present); credentials grouped by env; **Copy** on every row; public values shown in full, secrets as `•••• 1234`; expand arrow shows type, .env name, used in, notes, expiry, replaced date, old-key notice with "Remove old key", and actions **Replace key / Edit / Delete**.
- **Templates** (Stripe, OpenAI, Anthropic, AWS, GitHub, Google OAuth, Supabase, Cloudflare, Clerk, Custom): add the provider's usual credentials as **empty slots** per environment, with the default `.env` names and dashboard link. Template data is plain code, no network.
- **Add credential** sheet: paste value first (masked field, multi-line allowed); **auto-detect** kind/env/provider from known prefixes, *only the verified prefixes from the research* (`sk_live_ sk_test_ pk_live_ pk_test_ rk_live_ rk_test_ sk-ant-api sb_secret_ sb_publishable_ AKIA… GOCSPX- *.apps.googleusercontent.com -----BEGIN postgres:// postgresql:// mysql:// mongodb(+srv)://`; the unverified ones `whsec_ ghp_ github_pat_ sk-proj- re_ cfk_` may be detected but only as a *suggestion*); kind pills, env pills, name; "More options": where used, expiry date, .env name, notes.
- **Replace key** (rotation helper): new value saved; old value kept encrypted as `previous` for **7 days** (`deleteBy`), then shown in Needs attention until removed. "Remove old key" deletes it for real.
- **Copy as .env**: per provider and env, copies `NAME=value` lines for credentials that have a .env name; masked preview; warning for live/prod; clipboard cleared after 60 s (best effort, as in v1).
- Delete confirms in-page (no `confirm()`), and says it does not revoke the key at the provider.

### Logins tab
- As v1, plus: several sign-in methods per site, 2FA type, recovery-codes location ("Not written down" shown in amber), workspace, billing; stats add "without 2FA"; detail page lists the providers linked to this login ("Keys from this account").
- Add/Edit login form gets the new fields under "More options" so the basic form stays short.

### Settings
- Add a device (v1), **Connect AI tool** (new), **Download encrypted backup** (new), **Restore backup** (new), Export logins CSV (v1), Lock now, Sign out (v1).
- **Encrypted backup**: one JSON file with providers, credentials (still ciphertext), logins and the vault salt + check value. Readable only with the vault password. Restore requires the vault password and merges (same id → newer `updated_at` wins). This is also the tool for the move to Cloudflare.

### Migration of existing data (v1 → v2)
- Server migration adds the new tables/columns and keeps `api_keys` untouched.
- **Client migration** on the first unlock after the update: for each `api_keys` row, decrypt it, create (or reuse) a provider with that name, create a credential with `kind = secret` or `publishable` (from the old `type`), `env = none`, label = kind label, then delete the old row **only after** the new rows are saved and read back. A banner says "Moved 4 keys to the new layout." Safe to re-run if interrupted.
- Old login `method` → `methods: [method]`, `tfa: unknown`.

### Move to Cloudflare
1. Locally: update to v2, unlock once (migration runs), **Download encrypted backup**.
2. Deploy to Cloudflare by the README (owner runs `wrangler login`, `d1 create`, migrations, deploy, `secret put SETUP_SECRET`). RP_ID/RP_ORIGIN = the workers.dev host, set before the first passkey.
3. On the new address: first setup → create passkey → **Restore backup** with the vault password (the backup carries the same salt/check value, so the vault password stays the same).
4. Install on the phone: open the address, Add to Home Screen, sign in with "Add a device" code from the computer.
The local mode (`npm start`) keeps working; after the move the owner simply stops using it.

## MCP server

- **Language/runtime**: TypeScript on Node (same language as the app), official `@modelcontextprotocol/sdk`, stdio transport. Lives in the repo under `mcp/`, built and run locally. Free.
- **Setup command** (`npm run mcp:setup`): asks for the app address, the access code (from Settings → Connect AI tool) and the vault password; checks the password against the vault check value; stores address + access code + **vault key** in **Windows Credential Manager** via a keyring library (the builder picks a maintained one with Windows support, e.g. `@napi-rs/keyring`). The vault password itself is not stored. It prints the line to add the server to Claude Code (`claude mcp add authtracker -- node <path>/mcp/dist/index.js`). `npm run mcp:forget` removes the stored items.
- **Server auth**: `Authorization: Bearer <access code>` checked against `access_tokens` (hash, not revoked); updates `last_used_at`. The token may only call **read** routes: `GET /api/vault`, providers/credentials list, logins list. Every write route, device-code and access-token routes refuse it (403).
- **Tools** (all read-only toward the vault):
  - `list_providers(query?)` → name, credential count, envs present, linked login email, expiring/expired counts.
  - `get_provider(name)` → per credential: id, label, kind, env, envName, usedIn, notes, expires, last 4; **full value only for public kinds**.
  - `find_login(query)` → site, url, email, methods, 2FA, workspace, billing (no secrets exist here).
  - `expiring(days = 30)` → credentials expired or expiring, plus old keys pending deletion.
  - `write_env(provider, env, path, mode = "merge" | "replace")` → writes `NAME=value` lines for that provider/env (credentials with a .env name) into `path`. Merge keeps other lines and updates matching names; backs up an existing file to `<file>.bak` first. Refuses paths that aren't a file named `.env*` and warns (in the result) if the file isn't ignored by the project's `.gitignore`. **Returns only the names written, never values.** Live/prod writes are allowed but the result says so plainly.
- **No tool returns a secret value**; the MCP program never logs values. Revoking the access code in Settings stops it immediately.

## Security notes

- New: access tokens are hashed, revocable, read-only, rate-limited like other auth.
- **Fix the rate limiter before going public** (flagged by a security review of `src/worker/rateLimit.ts`): today it is one global counter, so on the public internet anyone could flood it and lock the owner out of login. Key it per client (`CF-Connecting-IP` on Cloudflare, the socket address on Node) and per endpoint, and count **failed** setup-secret / device-code / access-token attempts rather than every request, so login options/verify from the owner's devices are never blocked by others' traffic. On Workers, a per-isolate in-memory counter is acceptable as best effort; the Cloudflare rate-limiting binding is the builder's call if it's free.
- The vault key on the computer sits in Windows Credential Manager; anyone with the owner's unlocked Windows account could read it. Accepted for a personal dev machine; documented in the README, with `mcp:forget` and revoke as the remedy.
- Last 4 characters of secrets become visible in the app and to the AI (accepted industry practice; research [13]).
- Everything else from v1 stays (E2E encryption, single owner, CSP, lock, sign out).

## Decisions from the builder check (my calls unless marked)

1. **Restore on a fresh instance (my call):** when the server has no vault yet, the first-run vault screen offers **"Restore from backup"** next to "Create vault password". Restore may write the vault row (salt + check value from the file) only when no vault exists; the vault password is verified against the backup's check value *before* anything is written. With an existing vault, restore requires the same salt (same vault) and only merges records. The "never change the salt" rule otherwise stays.
2. **Edits from two devices (my call):** every `PUT` sends the record's `updated_at`; the server answers 409 `stale` if it changed meanwhile, and the app reloads that provider and shows "This changed on another device — check and try again." The app refetches when it becomes visible/focused, so the other device's changes appear without a manual reload.
3. **Deletions and backups (my call):** no tombstones. Restore is meant for moving to a new instance or disaster recovery; merging an older backup into a live instance can bring back records deleted since. The Restore screen says so.
4. **Duplicate provider names (my call):** allowed (two Stripe accounts are real). The client migration reuses an existing provider only on an exact case-insensitive name match. MCP tools take a provider name **or id**; if a name matches more than one provider, the tool returns the candidates with ids instead of guessing.
5. **Login removed (my call):** a provider whose linked login was deleted shows "Login removed" with a "Link a login" action; no server cascade (the link is encrypted).
7. **AI tools may not read `.env` files (owner's decision).** The MCP setup command offers (yes/no prompt, default yes) to add deny rules to the owner's **user-level** Claude Code settings (`~/.claude/settings.json`, `permissions.deny`) that block reading `.env` files in every project: `Read(**/.env)`, `Read(**/.env.*)` and the matching shell reads the builder can express as deny rules (e.g. `Bash(cat *.env*)`). It merges into the existing file without removing anything, makes a `.bak` copy first, and prints exactly what it added. The README explains the trade-off (the AI can't inspect `.env` to debug a missing variable) and how to undo it. This is best effort: it closes the common paths, not every possible one, and the README says so.
6. **Access-token routes (my call):** a separate read-only middleware on the specific GET routes the MCP needs (`/api/vault`, providers + credentials list, logins list). All other routes stay cookie-session only (`requireAuth` unchanged), so a token can never reach a write route. `GET /api/vault` is needed by the setup command to verify the vault password.

## Left to the builder

- Exact table/column names, API route shapes, and migration file layout.
- Component structure, keeping the preview's look and the existing `h()` / plain CSS style.
- Keyring library choice (must work on Windows; nice if also macOS/Linux).
- Backup file format details (versioned JSON).
- Tests: crypto round-trips for the new blobs, client migration (including interrupted runs), prefix detection, .env merge writer, token auth (read-only enforcement, revoke), backup/restore merge.

## Success looks like

- In the app: Stripe shows Live and Test groups; adding `sk_live_…` fills "Secret key · Live" by itself; an expiring GitHub token appears in Needs attention.
- On the phone (installed from Cloudflare), a key added on the laptop a moment earlier is there and copies.
- In Claude Code: "set up the Stripe test keys in this project" → the AI calls `write_env("Stripe", "test", ".env.local")`, the file has the right lines, and the chat shows only the names.
- The 4 existing keys are all present after the move, with nothing lost.
