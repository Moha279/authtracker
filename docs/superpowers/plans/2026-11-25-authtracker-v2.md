# AuthTracker v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Providers that hold many encrypted credentials (env tags, expiry, rotation, templates, .env copy), richer Logins, encrypted backup/restore, a read-only MCP server for AI tools, and a safe move to Cloudflare for phone sync.

**Architecture:** Same app: Hono API on Cloudflare Workers (and on Node via `src/server`), D1/SQLite, vanilla-TS frontend in `src/web`. New tables keep only the provider name readable; every credential detail is one AES-GCM blob made in the browser with the existing `src/web/vault.ts`. A new Node MCP program in `mcp/` reads through a revocable read-only access token and decrypts with the vault key kept in Windows Credential Manager.

**Tech Stack:** TypeScript, Hono, D1 / node:sqlite, WebCrypto, Vitest (+ @cloudflare/vitest-plugin), `@modelcontextprotocol/sdk`, `zod`, `@napi-rs/keyring`, `tsx`.

**Spec:** `docs/superpowers/specs/2026-11-25-authtracker-v2-design.md` (builds on `docs/superpowers/specs/2026-10-31-authtracker-design.md`).

## Global Constraints

- Only the provider **name** is plaintext; label, kind, env, value, envName, usedIn, notes, expires, rotated, previous, and provider meta (template, loginId, org, dashboardUrl, notes) live inside `v1.` ciphertext.
- Credential kinds: `publishable, secret, restricted, webhook, clientId, clientSecret, token, accessKeyId, connection, privateKey, projectId, other`. Public kinds (shown in full, visible to the AI): `publishable, clientId, accessKeyId, projectId`.
- Envs: `live, test, prod, staging, dev, none`. Colors: live/prod red, test amber, dev blue, staging purple, none grey.
- Secret values are never rendered; show `•••• ` + last 4 characters. Value size cap 16 KB (ciphertext cap stays `MAX_CIPHERTEXT = 16_384` in `src/worker/validate.ts`; raise it to `32_768` for the new `data`/`meta` columns because the JSON wrapper + base64 grows the value).
- Expiry warning window: 30 days. Old key kept after "Replace key": 7 days.
- Every `PUT` carries the record's `updatedAt`; mismatch → 409 `{ error: 'stale' }`.
- The access token is read-only: allowed only on `GET /api/vault`, `GET /api/providers`, `GET /api/credentials`, `GET /api/accounts`. Everything else stays cookie-session only.
- No MCP tool ever returns a secret value; the MCP program never logs values.
- UI copy and look follow the approved preview; no `confirm()`/`alert()`; build DOM with `h()` from `src/web/dom.ts`; plain CSS tokens in `src/web/styles.css`.
- Agents never run `wrangler login`, `--remote`, or `deploy`, and never read `data/`.

## Review Focus

1. A credential value over 16 KB (long PEM chain) → server 400 `too-large`, app shows "This value is too big (max 16 KB)" — tests in Task 2 and Task 7.
2. The v1→v2 migration interrupted half-way (tab closed) → running it again creates no duplicates and loses nothing — test in Task 6.
3. The same credential edited on two devices → second save gets 409 and nothing is overwritten — test in Task 2.
4. `write_env` into an existing `.env` with comments, quoted values, blank lines and CRLF → other lines kept byte-for-byte, matching names updated — test in Task 11.
5. A revoked access token → 401 at once; a valid token on a write route → 403 — test in Task 4.

---

## File Structure

```
migrations/0003_v2.sql                 providers, credentials_v2, access_tokens; accounts extra columns
src/shared/types.ts                    + ProviderRow, CredentialRow, ProviderMeta, CredentialData, EnvTag, CredentialKind, TfaType; AccountRow extended
src/shared/csv.ts                      new CSV columns, old 4-column files still import
src/worker/rateLimit.ts                per-client, failures-only limiter
src/worker/clientKey.ts                client identity (CF-Connecting-IP / Node socket)
src/worker/tokens.ts                   access-token hashing + read-only bearer middleware
src/worker/routes/providers.ts         providers CRUD
src/worker/routes/credentials.ts       credentials CRUD
src/worker/routes/accessTokens.ts      create / list / revoke
src/worker/routes/restore.ts           backup restore merge
src/web/credentials.ts                 pure: blob encode/decode, kinds, envs, detect, last4, attention, env lines
src/web/templates.ts                   provider templates (plain data)
src/web/migrate.ts                     client v1→v2 migration
src/web/backup.ts                      pure: build/parse backup file
src/web/screens/keysTab.ts             rewritten: provider list + Needs attention
src/web/screens/providerPage.ts        provider page
src/web/screens/credentialSheet.ts     add / edit / replace sheets, add-provider sheet, .env sheet
src/web/screens/accountsTab.ts         logins v2 fields
src/web/screens/settings.ts            + Connect AI tool, Backup, Restore
src/web/screens/vault.ts               + "Restore from backup" on first run
mcp/src/vaultKey.ts                    Node key derivation + decrypt matching src/web/vault.ts
mcp/src/client.ts                      API client with bearer token
mcp/src/envFile.ts                     .env merge writer
mcp/src/tools.ts                       tool handlers (pure over a data snapshot)
mcp/src/index.ts                       MCP stdio server
mcp/src/setup.ts                       setup / forget commands, keyring, Claude Code deny rules
test/mcp/*.test.ts                     MCP tests (node project)
```

---

### Task 1: Rate limiter per client, failures only

**Files:**
- Create: `src/worker/clientKey.ts`
- Modify: `src/worker/rateLimit.ts`, `src/worker/index.ts`, `src/worker/routes/auth.ts`, `src/server/index.ts` (pass the socket address)
- Test: `test/worker/rateLimit.test.ts`

**Interfaces:**
- Produces: `clientKey(c: Context): string` — `CF-Connecting-IP` header, else the Node socket address (set by `src/server/index.ts` as request header `x-authtracker-client` *only after deleting any incoming header of that name*), else `'unknown'`.
- Produces: `createFailureLimiter(max: number, windowMs: number): { blocked(key: string, now?: number): number /* seconds to wait, 0 = ok */; fail(key: string, now?: number): void; reset(key: string): void }`, exported singleton `authFailures = createFailureLimiter(10, 15 * 60_000)`.
- Keys are `${clientKey(c)}:${endpoint}`. Count failures of: wrong setup secret, wrong/expired device code, failed passkey verification, invalid access token. Blocked → 429 `{ error: 'too-many-requests' }` with `Retry-After`. Login options/verify are never blocked for a client with no failures. Remove the old global `rateLimit(20, 60_000)` middleware.

- [ ] **Step 1: Write failing tests** — `blocks a client after 10 failures for that endpoint`; `another client is not blocked`; `the same client on another endpoint is not blocked`; `successful requests are never counted` (21 good `POST /api/auth/login/options` from one client → none is 429); `wrong setup secret 11 times from client A → 429 for A, client B with the right secret still gets 200`.
- [ ] **Step 2:** `npx vitest run test/worker/rateLimit.test.ts` → FAIL.
- [ ] **Step 3:** Implement as above; wire `fail()` into the failure branches of `src/worker/routes/auth.ts`.
- [ ] **Step 4:** `npx vitest run` → all PASS (existing `security.test.ts` expectations about the old global limiter are updated, not deleted).
- [ ] **Step 5:** Commit `fix: per-client rate limit on failed sign-in attempts`.

### Task 2: v2 schema, shared types, providers + credentials API

**Files:**
- Create: `migrations/0003_v2.sql`, `src/worker/routes/providers.ts`, `src/worker/routes/credentials.ts`
- Modify: `src/shared/types.ts`, `src/worker/validate.ts`, `src/worker/index.ts`
- Test: `test/worker/providers.test.ts`

**Interfaces:**
- Produces types: `EnvTag`, `CredentialKind`, `TfaType = 'app'|'sms'|'passkey'|'key'|'none'|'unknown'`, `ProviderRow { id; name; meta: string /* ciphertext */; createdAt; updatedAt }`, `CredentialRow { id; providerId; data: string /* ciphertext */; createdAt; updatedAt }`, `ProviderMeta { template: string; loginId: string | null; org: string; dashboardUrl: string; notes: string }`, `CredentialData { label; kind: CredentialKind; env: EnvTag; value; envName; usedIn; notes; expires; rotated; previous: null | { value: string; replacedOn: string; deleteBy: string } }`.
- Routes (session only): `GET /api/providers`, `POST /api/providers {name, meta}`, `PUT /api/providers/:id {name?, meta?, updatedAt}`, `DELETE /api/providers/:id` (deletes its credentials in the same batch); `GET /api/credentials`, `POST /api/credentials {providerId, data}`, `PUT /api/credentials/:id {data, updatedAt}`, `DELETE /api/credentials/:id`. Errors: 400 `invalid`, 400 `too-large` (ciphertext > 32_768), 404 `not-found`, 409 `stale`.
- Migration adds tables `providers`, `credentials_v2 (… FOREIGN KEY provider_id)`, `access_tokens (id, label, token_hash UNIQUE, created_at, last_used_at, revoked_at)`, and accounts columns `methods TEXT, tfa TEXT, recovery_location TEXT, workspace TEXT, billing TEXT` (all nullable). `api_keys` untouched.

- [ ] **Step 1: Write failing tests** — provider + credential round trip; plaintext `data` (`"sk_live_x"`) → 400 `invalid`; 32_769-char ciphertext → 400 `too-large`; **stale**: two `PUT`s with the same old `updatedAt` → first 200, second 409 and the stored `data` equals the first PUT's; delete provider removes its credentials; all routes 401 without session; migration applies on the Node SQLite runner too (`test/server/local.test.ts` gets one check that `providers` exists).
- [ ] **Step 2:** `npx vitest run test/worker/providers.test.ts` → FAIL.
- [ ] **Step 3:** Implement with prepared statements; stale check as `UPDATE … WHERE id = ? AND updated_at = ?` and `changes === 0` → 404 or 409 (look up which).
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat: providers and credentials API (v2 schema)`.

### Task 3: Logins v2 fields + CSV

**Files:**
- Modify: `src/shared/types.ts` (AccountRow), `src/shared/csv.ts`, `src/worker/validate.ts`, `src/worker/routes/accounts.ts`
- Test: `test/shared/csv.test.ts`, `test/worker/data.test.ts`

**Interfaces:**
- `AccountRow` gains `methods: SignInMethod[]` (≥ 1), `tfa: TfaType`, `recoveryLocation: string`, `workspace: string`, `billing: string`; `method` stays as `methods[0]` for old clients. Reading a row with `methods` NULL returns `[method]` and `tfa: 'unknown'`.
- CSV header (exact): `name,url,email,methods,tfa,recovery_location,workspace,billing`, methods joined by `|`. `parseCsv` also accepts the old `name,url,email,method` header.

- [ ] **Step 1: Failing tests** — old 4-column CSV imports with `methods: ['google']`, `tfa: 'unknown'`; new CSV round-trip with `methods: ['github','passkey']`; unknown tfa `fax` → `CsvError` "CSV line 2: …"; API stores and returns the new fields; an old row (methods NULL) reads as `[method]`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat: logins with several sign-in methods, 2FA and recovery location`.

### Task 4: Access tokens + read-only bearer auth

**Files:**
- Create: `src/worker/tokens.ts`, `src/worker/routes/accessTokens.ts`
- Modify: `src/worker/index.ts`, `src/worker/session.ts` (export `isSignedIn` unchanged)
- Test: `test/worker/tokens.test.ts`

**Interfaces:**
- Produces: `POST /api/access-tokens {label}` (session) → `{ id, token }` (token: 32 random bytes base64url, prefixed `atk_`, shown once; stored as `hashToken(token)`); `GET /api/access-tokens` → `[{ id, label, createdAt, lastUsedAt, revokedAt }]`; `DELETE /api/access-tokens/:id` → sets `revoked_at`.
- Produces: `readAuth` middleware = session **or** `Authorization: Bearer atk_…` (valid, not revoked; updates `last_used_at`), applied only to `GET /api/vault`, `GET /api/providers`, `GET /api/credentials`, `GET /api/accounts`. The global `requireAuth` stays for every other route, so a bearer request to any other route gets 401 (no session) — and a request carrying both a bearer header and no session on a write route gets 401, never 200. Invalid bearer → 401 and `authFailures.fail(\`${clientKey}:token\`)`.

- [ ] **Step 1: Failing tests** — token reads providers/credentials/accounts/vault (200); same token on `POST /api/credentials`, `DELETE /api/providers/x`, `POST /api/access-tokens`, `POST /api/auth/device-code` → 401 or 403, never 2xx; after revoke → 401; random `atk_` string → 401; list never contains the token or hash.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat: read-only access tokens for AI tools`.

### Task 5: Client credential model, templates, detection

**Files:**
- Create: `src/web/credentials.ts`, `src/web/templates.ts`
- Test: `test/web/credentials.test.ts`

**Interfaces:**
- Produces in `credentials.ts`: `KINDS: Record<CredentialKind, { label: string; public: boolean }>`; `ENV_LABEL: Record<EnvTag, string>`; `isPublic(kind)`; `last4(value): string`; `sealCredential(key: CryptoKey, d: CredentialData): Promise<string>` / `openCredential(key, ciphertext): Promise<CredentialData>` (JSON inside `encryptKey`/`decryptKey`, `openCredential` fills missing fields with defaults; `sealCredential` throws `TooLargeError` when `value.length > 16_384`); `sealMeta` / `openMeta` the same for `ProviderMeta`; `detect(value): { kind: CredentialKind; env: EnvTag | null; provider: string | null; confident: boolean } | null` with the verified prefixes from the spec (`confident: true`) and the unverified ones `whsec_ ghp_ github_pat_ sk-proj- re_ cfk_` (`confident: false`); `attention(items: { provider: string; providerId: string; id: string; data: CredentialData }[], today: Date): { providerId; credentialId; label; text }[]` (expired, ≤ 30 days, old key pending); `envLines(items: CredentialData[]): string` (`NAME=value`, only items with `envName`, value with a newline or spaces wrapped in double quotes, `"` and `\` escaped).
- Produces in `templates.ts`: `TEMPLATES: Record<string, { color: string; dashboardUrl: string; envs: EnvTag[]; slots: CredentialKind[]; envName: Partial<Record<CredentialKind, string>> }>` with exactly the preview's entries (Stripe, OpenAI, Anthropic, AWS, GitHub, Google OAuth, Supabase, Cloudflare, Clerk, Custom) and their dashboard URLs and env names.

- [ ] **Step 1: Failing tests** — seal/open round trip with a 10 KB PEM value; a 16_385-char value → `TooLargeError`; `detect('sk_live_abc')` → secret/live/Stripe/confident; `detect('pk_test_x')`; `detect('AKIAIOSFODNN7EXAMPLE')` → accessKeyId; `detect('whsec_x').confident === false`; `detect('hello') === null`; `attention` with expires = today+13 → "expires in 13d", today−4 → "expired 4d ago", today+31 → none, previous.deleteBy set → "delete old key by …"; `envLines` quotes a multi-line PEM and skips items with no envName; `last4('abc')` → `'abc'`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `feat: credential model, templates and key detection`.

### Task 6: Client migration v1 → v2

**Files:**
- Create: `src/web/migrate.ts`
- Test: `test/web/migrate.test.ts`

**Interfaces:**
- Consumes: Task 2 routes, Task 5 `sealCredential`/`sealMeta`, `decryptKey`, `api`.
- Produces: `migrateV1Keys(key: CryptoKey, io?: MigrateIO): Promise<{ moved: number }>` where `MigrateIO` = `{ listOld(): Promise<ApiKeyRow[]>; listProviders(): Promise<ProviderRow[]>; listCredentials(): Promise<CredentialRow[]>; createProvider(name, meta): Promise<ProviderRow>; createCredential(providerId, data): Promise<CredentialRow>; deleteOld(id): Promise<void> }` (default = real API; tests pass a fake).
- Algorithm: for each old row → provider by exact case-insensitive name (reuse or create with `template` = matching TEMPLATES key or `'Custom'`) → **idempotency**: the new credential's `notes` gets `migrated:<old id>`; skip creating if an existing credential of that provider decrypts to notes containing that marker → create → read back (`listCredentials` contains it) → only then `deleteOld`. `type: 'secret'` → kind `secret`, `'public'` → `publishable`; env `none`; label = kind label.

- [ ] **Step 1: Failing tests** — 4 old rows (2 providers) → 2 providers, 4 credentials, 0 old rows, `moved: 4`; **interrupted**: fake `deleteOld` throws on the 3rd row → run again → still exactly 4 credentials and 0 old rows; decrypted values equal the old plaintext; nothing deleted if `createCredential` fails.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `feat: move v1 keys into providers on unlock`.

### Task 7: Keys tab v2 (list, provider page, sheets)

**Files:**
- Rewrite: `src/web/screens/keysTab.ts`; Create: `src/web/screens/providerPage.ts`, `src/web/screens/credentialSheet.ts`
- Modify: `src/web/tabs.ts`, `src/web/main.ts` (run `migrateV1Keys` once after unlock, banner "Moved N keys to the new layout."), `src/web/styles.css`, `src/web/errors.ts` (`stale` → "This changed on another device — check and try again.", `too-large` → "This value is too big (max 16 KB).")
- Delete: `src/web/keys.ts` and its test once nothing imports it
- Test: `test/web/keysTab.test.ts` (pure helpers only)

**Interfaces:**
- Consumes: Tasks 2, 5, 6. `renderKeysTab(el: HTMLElement, vaultKey: CryptoKey): () => void` keeps its signature for `tabs.ts`.
- Produces pure helpers in `keysTab.ts`: `searchProviders(providers: OpenProvider[], q: string): OpenProvider[]` (matches name, labels, usedIn, envName, case-insensitive), where `OpenProvider = { row: ProviderRow; meta: ProviderMeta; creds: { row: CredentialRow; data: CredentialData }[] }`.
- Behavior exactly as the preview: list (search, Add provider, Needs attention, rows with avatar color from TEMPLATES, count, login email, env chips under the email), provider page (facts, env filter, grouped rows, Copy, `•••• last4`, expand with details + Replace / Edit / Delete, empty template slots with Add), Add-credential sheet (masked multi-line paste field first, detection banner — "Looks like …" for confident, "Might be …" for not confident — kind pills, env pills, name, More options), Add-provider sheet (template grid, name, login select, account/project), Replace sheet (old value → `previous`, `deleteBy` = today + 7), "Remove old key", Copy-as-.env sheet (env pills, masked preview, live/prod warning, copies `envLines`, clipboard cleared after 60 s), in-page delete confirm. Phone: list → page with back button; ≥ 900 px: two columns. Copy uses the existing iPhone-safe `ClipboardItem` path from v1's keysTab.
- A provider whose `meta.loginId` no longer exists shows "Login removed" with a **Link a login** action. The delete confirm says "This removes it from AuthTracker on all your devices. It does not revoke it at <provider>."
- Refetch providers + credentials on `visibilitychange` → visible. On 409 show the `stale` message and reload that provider.

- [ ] **Step 1: Failing tests** for `searchProviders` (finds "Stripe" by `.env` name `STRIPE_SECRET_KEY`, by usedIn "shop-api", case-insensitive).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement helpers and screens. **Step 4:** `npx vitest run`, `npx tsc --noEmit`, `npm run build` → PASS.
- [ ] **Step 5: Check by hand** with `npm start` (local Node mode, a fresh `DATA_DIR` of your own in the scratchpad, **not** `data/`): add Stripe via template, paste `sk_test_123` → detected; replace it → "Old key pending"; Copy as .env; phone width 375 px and desktop 1280 px; no secret text in the DOM (search the page text for the value).
- [ ] **Step 6:** Commit `feat: keys tab with providers, environments, expiry and rotation`.

### Task 8: Logins tab v2

**Files:**
- Modify: `src/web/screens/accountsTab.ts`, `src/web/accounts.ts`, `src/web/styles.css`
- Test: `test/web/accountsTab.test.ts`

**Interfaces:**
- Consumes: Task 3 fields; Task 7's providers (for "Keys from this account": providers whose decrypted `meta.loginId` equals the login id — pass them in via a `getLinkedProviders(loginId): string[]` callback from `tabs.ts`).
- `stats(rows)` gains `withoutTfa: number` (tfa `none`); stats line "N accounts · P% Google · K without 2FA". Detail shows methods joined with " or ", 2FA, recovery location ("Not written down" in amber when empty), workspace, billing. Add/Edit: methods as multi-select pills (≥ 1), new fields under "More options".

- [ ] **Step 1: Failing tests** — `stats` counts `withoutTfa`; `filterAccounts` also matches workspace; methods multi-select helper `toggleMethod(['google'], 'github')` → `['google','github']`, can't remove the last one.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** tests + typecheck + build → PASS.
- [ ] **Step 5:** Commit `feat: logins tab with 2FA, recovery location, workspace and billing`.

### Task 9: Encrypted backup, restore, first-run restore

**Files:**
- Create: `src/web/backup.ts`, `src/worker/routes/restore.ts`
- Modify: `src/web/screens/settings.ts`, `src/web/screens/vault.ts`, `src/worker/index.ts`
- Test: `test/web/backup.test.ts`, `test/worker/restore.test.ts`

**Interfaces:**
- Backup file (JSON, `authtracker-backup-YYYY-MM-DD.json`): `{ format: 'authtracker-backup', version: 1, createdAt, vault: { salt, checkValue }, providers: ProviderRow[], credentials: CredentialRow[], accounts: AccountRow[] }` — everything already encrypted stays ciphertext; nothing is decrypted to build it.
- `buildBackup(data): string`, `parseBackup(text): Backup` (throws `BackupError` with a readable message for wrong format/version).
- `POST /api/restore {vault?, providers, credentials, accounts}` (session only): if no vault exists and `vault` given → insert it; if a vault exists its salt must equal `vault.salt` else 409 `different-vault`; merge rows by id, newer `updatedAt` wins; one `db.batch`; returns `{ created, updated }`.
- First run (`createVaultScreen`): second button **Restore from backup** → pick file → `parseBackup` → ask vault password → `unlockVault(password, backup.vault.salt, backup.vault.checkValue)` must succeed **before** calling `/api/restore` → `saveDeviceKey` → continue. Settings: **Download encrypted backup**, **Restore backup** (with the warning "Restoring an older backup can bring back things you deleted since.").

- [ ] **Step 1: Failing tests** — `parseBackup` rejects other JSON; restore into empty instance writes vault + rows; restore with a different salt → 409 and nothing written; merge keeps the newer row; wrong password → `unlockVault` null → no request made (web test with fake fetch).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** tests + typecheck + build → PASS.
- [ ] **Step 5:** Commit `feat: encrypted backup and restore`.

### Task 10: Connect AI tool (Settings)

**Files:**
- Create: `src/web/screens/aiConnect.ts`
- Modify: `src/web/screens/settings.ts`

**Interfaces:**
- Consumes Task 4 routes. Sheet: label field (default "Claude Code on <device>"), Create → shows the `atk_…` code once with Copy and the setup command `npm run mcp:setup`; list of codes with created / last used / Revoke (in-page confirm).

- [ ] **Step 1:** Implement (UI only; logic is covered by Task 4 tests).
- [ ] **Step 2:** `npx tsc --noEmit`, `npm run build` → PASS; by hand in local mode: create, copy, revoke.
- [ ] **Step 3:** Commit `feat: connect AI tool screen`.

### Task 11: MCP server

**Files:**
- Create: `mcp/src/vaultKey.ts`, `mcp/src/client.ts`, `mcp/src/envFile.ts`, `mcp/src/tools.ts`, `mcp/src/index.ts`
- Modify: `package.json` (deps `@modelcontextprotocol/sdk`, `zod`; script `"mcp": "tsx mcp/src/index.ts"`), `vitest.config.ts` (node project includes `test/mcp/**`), `tsconfig.json` (include `mcp`)
- Test: `test/mcp/vaultKey.test.ts`, `test/mcp/envFile.test.ts`, `test/mcp/tools.test.ts`

**Interfaces:**
- `deriveVaultKeyBytes(password: string, saltB64: string): Promise<Uint8Array>` — PBKDF2-SHA-256, 600 000 iterations, `password.normalize('NFC')`, 256 bits: **byte-identical** to `src/web/vault.ts`. `importVaultKey(bytes): Promise<CryptoKey>`; reuse `decryptKey` and `openCredential`/`openMeta` from `src/web` (they only use WebCrypto).
- `client.ts`: `fetchSnapshot(cfg: { url: string; token: string }): Promise<{ providers: ProviderRow[]; credentials: CredentialRow[]; accounts: AccountRow[] }>`.
- `tools.ts` (pure over a decrypted snapshot): `listProviders(snap, query?)`, `getProvider(snap, nameOrId)` (several matches → `{ ambiguous: [{id, name, org}] }`), `findLogin(snap, query)`, `expiring(snap, days = 30, today)`, and `writeEnv(snap, { provider, env, path, mode })` → `{ written: string[]; file: string; warnings: string[] }`. Outputs follow the spec's tool list; secret kinds expose only `last4`.
- `envFile.ts`: `mergeEnv(existing: string, lines: Record<string, string>): string` — keep every other line (comments, blanks, quoting) byte-for-byte, keep the file's line ending (CRLF or LF), replace `NAME=` lines in place, append new names at the end; `writeEnvFile(path, lines, mode)` — `path` must be absolute and its basename match `/^\.env(\..+)?$/` else throw; copies an existing file to `<path>.bak` first; warning when `git check-ignore -q` says the file is not ignored (or it's not a git repo).
- `index.ts`: stdio MCP server registering `list_providers`, `get_provider`, `find_login`, `expiring`, `write_env` with zod input schemas; reads config from keyring (Task 12 `loadConfig()`); fetches + decrypts per call; tool errors are readable text; **never** puts a secret value in a result or `console` output.

- [ ] **Step 1: Failing tests** — a ciphertext made by `src/web/vault.ts` (`createVault` + `sealCredential`) decrypts with `deriveVaultKeyBytes` + `importVaultKey`; `mergeEnv` keeps `# comment`, `QUOTED="a b"`, blank lines and CRLF, updates `STRIPE_SECRET_KEY`, appends a new name; `writeEnvFile` refuses `/tmp/notes.txt` and a relative path; `getProvider` returns `last4` and no `value` for a secret, full value for `publishable`; two "Stripe" providers → `ambiguous`; serialized results of every tool for a fixture never contain any secret value string (loop over all secret values and assert `!JSON.stringify(result).includes(v)`).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npx vitest run`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5:** Commit `feat: read-only MCP server for AI tools`.

### Task 12: MCP setup command, keyring, .env read block

**Files:**
- Create: `mcp/src/setup.ts`, `mcp/src/config.ts`
- Modify: `package.json` (dep `@napi-rs/keyring`; scripts `"mcp:setup": "tsx mcp/src/setup.ts"`, `"mcp:forget": "tsx mcp/src/setup.ts --forget"`)
- Test: `test/mcp/setup.test.ts`

**Interfaces:**
- `config.ts`: `saveConfig({ url, token, vaultKeyB64 })`, `loadConfig(): { url; token; vaultKey: CryptoKey } | null`, `forgetConfig()` — keyring service `authtracker-mcp`, accounts `url`, `token`, `vault-key`; injectable store for tests.
- `setup.ts` flow (Node `readline`, password input not echoed): ask URL → ask access code → `GET /api/vault` with it (401 → "That code is wrong or revoked") → ask vault password → derive + verify with `checkValue` (wrong → ask again, max 3) → `saveConfig` (never stores the password) → ask "Block AI tools from reading .env files? (Y/n)" → on yes `addEnvDenyRules(settingsPath = ~/.claude/settings.json)` → print the exact command `claude mcp add authtracker -- npx tsx "<abs path>/mcp/src/index.ts"` and what was added.
- `addEnvDenyRules(path): { added: string[] }` — create the file if missing; otherwise copy to `settings.json.bak`, parse, add to `permissions.deny` the rules `Read(**/.env)`, `Read(**/.env.*)`, `Bash(cat *.env*)`, `Bash(type *.env*)` that aren't there yet, keep every other key and rule, write back with 2-space JSON.

- [ ] **Step 1: Failing tests** — `addEnvDenyRules` on a settings file with other permissions and hooks keeps them, adds 4 rules, writes `.bak`; running it twice adds nothing the second time; on a missing file creates `{ permissions: { deny: [...] } }`; `saveConfig`/`loadConfig` round trip with a fake store; `forgetConfig` empties it.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `npx vitest run`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5:** Commit `feat: MCP setup with Windows Credential Manager and .env read block`.

### Task 13: README — move to Cloudflare, phone, AI tools

**Files:**
- Modify: `README.md`, `wrangler.toml` (comment that `[vars]` are production values)

- [ ] **Step 1:** README sections, plain words, every command in its own block: **What's new in v2**; **Move to Cloudflare** (local: update, unlock once — migration banner — Download encrypted backup; Cloudflare: login, `d1 create`, paste id, migrations `--remote`, deploy, `secret put SETUP_SECRET`, set `RP_ID`/`RP_ORIGIN` before the first passkey; new address: first setup → Restore from backup → vault password); **Phone** (open the address, Add to Home Screen on Android/iPhone, Settings → Add a device on the computer); **AI tools (MCP)** (Settings → Connect AI tool → `npm run mcp:setup` → paste the printed `claude mcp add` line; what the AI can and can't see; the `.env` read block, its trade-off, and how to undo it; `npm run mcp:forget` and Revoke); security note that the vault key sits in Windows Credential Manager.
- [ ] **Step 2:** Check every command against `package.json` and `wrangler.toml`. Commit `docs: v2 README (Cloudflare move, phone, AI tools)`.
