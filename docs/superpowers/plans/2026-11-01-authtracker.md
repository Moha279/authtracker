# AuthTracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A single-owner, installable web app with two tabs, end-to-end-encrypted API keys and an Auth Tracker list of which email and sign-in method was used per website, synced across phone and desktop.

**Architecture:** One Cloudflare Worker serves a small JSON API (Hono) plus the built frontend as static assets. Data lives in Cloudflare D1. Login uses passkeys (`@simplewebauthn`). API keys are encrypted in the browser with AES-GCM using a key derived from a vault password; the server only stores ciphertext.

**Tech Stack:** TypeScript, Cloudflare Workers + D1 + Static Assets, Hono, @simplewebauthn/server + @simplewebauthn/browser, Vite (vanilla TS frontend, no UI framework), Vitest (+ @cloudflare/vitest-pool-workers for Worker tests).

**Spec:** `docs/superpowers/specs/2026-10-31-authtracker-design.md`

## Global Constraints

- No passwords stored anywhere: no website passwords and no owner password. The vault password never leaves the browser.
- API key plaintext never leaves the browser and is never rendered on screen. Copy only.
- An API key entry has exactly: provider, type (`secret` | `public`), key.
- Single owner: the first passkey needs `SETUP_SECRET`. Later passkeys need a one-time device code created by a signed-in device.
- App lock: ask for the passkey again after more than **5 minutes** away. Server session lasts **30 days**.
- Only "Sign out" clears the device's vault key. Session expiry does not.
- Domain: the `*.workers.dev` address. WebAuthn `rpID` comes from the `RP_ID` env var.
- Sign-in methods: `google`, `github`, `apple`, `microsoft`, `email`, `passkey`, `other`.
- Mobile-first, light and dark mode, large tap targets. Code stays small and readable for a beginner.

## Review Focus

1. Provider typed with different case or spaces ("openai", " OpenAI ") → treated as the same provider button. Test in Task 2.
2. Wrong vault password on a new device → a clear "wrong password" error, and nothing stored or overwritten. Test in Task 3.
3. CSV fields containing commas, quotes, or newlines → export, then import, gives identical entries. Test in Task 2.
4. Pasted link without a scheme ("netflix.com") or junk text → still a sensible name or an empty string, never a crash. Test in Task 2.
5. Session expired while the app is open → API answers 401 and the app shows the passkey screen, not a blank page. Test in Task 4 (401 contract) and checked by hand in Task 6.

---

## File Structure

```
package.json, tsconfig.json, wrangler.toml, vite.config.ts, vitest.config.ts
migrations/0001_init.sql          D1 schema
src/shared/types.ts               types shared by worker and web
src/shared/nameFromUrl.ts         link → website name
src/shared/csv.ts                 Auth Tracker CSV export/import + merge
src/shared/providers.ts           provider name normalising
src/worker/index.ts               Hono app, mounts routes, serves assets
src/worker/session.ts             session cookie create/check, requireAuth
src/worker/owner.ts               single-owner rules (pure)
src/worker/routes/auth.ts         passkey register/login, device codes, logout
src/worker/routes/vault.ts        vault salt + check value
src/worker/routes/keys.ts         API keys CRUD (ciphertext only)
src/worker/routes/accounts.ts     Auth Tracker CRUD + bulk import
src/web/index.html, src/web/main.ts, src/web/styles.css
src/web/api.ts                    fetch wrapper, 401 → lock screen
src/web/vault.ts                  derive/encrypt/decrypt + IndexedDB key store
src/web/lock.ts                   5-minute app lock
src/web/screens/setup.ts          first setup, vault password, add-device
src/web/screens/keysTab.ts        API Keys tab
src/web/screens/accountsTab.ts    Auth Tracker tab
src/web/public/manifest.webmanifest, sw.js, icon-192.png, icon-512.png
scripts/reset-owner.sql           recovery
README.md                         setup, deploy, recovery
test/...                          mirrors src/
```

---

### Task 1: Project scaffold, database schema, health check

**Files:**
- Create: `package.json`, `tsconfig.json`, `wrangler.toml`, `vite.config.ts`, `vitest.config.ts`, `.gitignore`, `migrations/0001_init.sql`, `src/worker/index.ts`, `src/shared/types.ts`
- Test: `test/worker/health.test.ts`

**Interfaces:**
- Produces: `app` (Hono) default-exported from `src/worker/index.ts`. `Env` type `{ DB: D1Database; ASSETS: Fetcher; SETUP_SECRET: string; RP_ID: string; RP_ORIGIN: string }`. Shared types in `src/shared/types.ts`:
  - `SignInMethod = 'google'|'github'|'apple'|'microsoft'|'email'|'passkey'|'other'`
  - `KeyType = 'secret'|'public'`
  - `ApiKeyRow { id: string; provider: string; type: KeyType; ciphertext: string; createdAt: string }`
  - `AccountRow { id: string; name: string; url: string; email: string; method: SignInMethod; createdAt: string; updatedAt: string }`

Schema (`migrations/0001_init.sql`): tables `credentials(id TEXT PK, public_key BLOB, counter INTEGER, transports TEXT, created_at TEXT)`, `sessions(id TEXT PK, expires_at TEXT)`, `device_codes(code TEXT PK, expires_at TEXT)`, `challenges(id TEXT PK, challenge TEXT, kind TEXT, expires_at TEXT)`, `vault(id INTEGER PK CHECK(id=1), salt TEXT, check_value TEXT)`, `api_keys(id TEXT PK, provider TEXT, type TEXT, ciphertext TEXT, created_at TEXT)`, `accounts(id TEXT PK, name TEXT, url TEXT, email TEXT, method TEXT, created_at TEXT, updated_at TEXT)`.

- [ ] **Step 1:** Run `git init`. Create the config files. `wrangler.toml` has: a D1 binding `DB`, `assets = { directory = "dist", binding = "ASSETS", not_found_handling = "single-page-application" }`, `[vars] RP_ID` / `RP_ORIGIN`, and `compatibility_flags = ["nodejs_compat"]`. Vitest uses `@cloudflare/vitest-pool-workers` with the migrations applied for `test/worker/**`, and the plain node environment for `test/shared/**` and `test/web/**`.
- [ ] **Step 2: Write the failing test** `test/worker/health.test.ts`: `GET /api/health` → status 200, body `{ ok: true }`.
- [ ] **Step 3:** Run `npx vitest run test/worker/health.test.ts`. Expected: FAIL (route missing).
- [ ] **Step 4:** Add `app.get('/api/health', ...)` in `src/worker/index.ts`. Let unmatched non-`/api` paths fall through to `env.ASSETS.fetch`.
- [ ] **Step 5:** Run the test again. Expected: PASS.
- [ ] **Step 6:** Commit with `git commit -m "chore: scaffold worker, D1 schema, health route"`.

### Task 2: Shared logic: name from link, provider names, CSV

**Files:**
- Create: `src/shared/nameFromUrl.ts`, `src/shared/providers.ts`, `src/shared/csv.ts`
- Test: `test/shared/nameFromUrl.test.ts`, `test/shared/providers.test.ts`, `test/shared/csv.test.ts`

**Interfaces:**
- Produces:
  - `nameFromUrl(input: string): string`
  - `normalizeProvider(name: string): string` (trims and collapses spaces, keeps the display case of the first one saved)
  - `providerKey(name: string): string` (lower-case, trimmed; used for matching)
  - `toCsv(rows: AccountRow[]): string`
  - `type ParsedRow = Omit<AccountRow,'id'|'createdAt'|'updatedAt'>` (exported)
  - `parseCsv(text: string): ParsedRow[]` (throws `CsvError` with a line number on bad rows)
  - `mergeAccounts(existing: AccountRow[], incoming: ParsedRow[]): { toCreate: ParsedRow[]; toUpdate: AccountRow[] }`. The match is on `providerKey(name)` + lower-cased email.
- CSV header (exact): `name,url,email,method`

- [ ] **Step 1: Write failing tests:**
  - `nameFromUrl('https://www.netflix.com/login') === 'Netflix'`
  - `nameFromUrl('netflix.com') === 'Netflix'`
  - `nameFromUrl('platform.openai.com') === 'Openai'` (the main domain label, capitalised)
  - `nameFromUrl('bbc.co.uk') === 'Bbc'`
  - `nameFromUrl('not a url') === ''`
  - `nameFromUrl('') === ''`
  - `providerKey(' OpenAI ') === providerKey('openai')`
  - CSV round-trip: rows with name `Acme, Inc.`, an email containing `"`, and a url with a newline → `parseCsv(toCsv(rows))` deep-equals the input fields.
  - `parseCsv` with an unknown method `fax` throws `CsvError` mentioning line 2.
  - `mergeAccounts`: incoming `Netflix / ME@gmail.com` with an existing `netflix / me@gmail.com` → 1 update and 0 creates.
- [ ] **Step 2:** Run `npx vitest run test/shared`. Expected: FAIL.
- [ ] **Step 3: Implement.** `nameFromUrl`: add `https://` if there is no scheme, parse with `URL`, and return `''` on failure or a host without a dot. Drop `www.` and handle the two-part endings `co.uk`, `com.au`, `co.jp`, `com.br`. Take the label before the public suffix and capitalise its first letter. CSV: RFC 4180 quoting, written by hand with no library.
- [ ] **Step 4:** Run `npx vitest run test/shared`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: name-from-link, provider matching, CSV import/export`.

### Task 3: Vault encryption (browser)

**Files:**
- Create: `src/web/vault.ts`
- Test: `test/web/vault.test.ts` (node env: `globalThis.crypto` is WebCrypto; use the `fake-indexeddb` dev dependency)

**Interfaces:**
- Produces:
  - `createVault(password: string): Promise<{ salt: string; checkValue: string; key: CryptoKey }>`
  - `unlockVault(password: string, salt: string, checkValue: string): Promise<CryptoKey | null>` (`null` = wrong password)
  - `encryptKey(key: CryptoKey, plaintext: string): Promise<string>`
  - `decryptKey(key: CryptoKey, ciphertext: string): Promise<string>`
  - `saveDeviceKey(key: CryptoKey): Promise<void>`, `loadDeviceKey(): Promise<CryptoKey | null>`, `clearDeviceKey(): Promise<void>`
- Values: PBKDF2-SHA-256, **600,000** iterations, a 16-byte random salt, an AES-GCM 256-bit key, **non-extractable**, and a 12-byte random IV per encryption. Ciphertext string format `v1.<base64 iv>.<base64 data>`. `checkValue` = `encryptKey(key, "authtracker-check")`. IndexedDB database `authtracker`, store `vault`, record id `device-key`.

- [ ] **Step 1: Write failing tests:** encrypt/decrypt round-trip; two encryptions of the same text differ; `unlockVault` with the right password returns a key that decrypts an earlier ciphertext; `unlockVault` with the wrong password returns `null` and does not throw; `saveDeviceKey` → `loadDeviceKey` returns a usable key; after `clearDeviceKey`, `loadDeviceKey()` is `null`; the derived key has `extractable === false`.
- [ ] **Step 2:** Run `npx vitest run test/web/vault.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with `crypto.subtle` only (no crypto library).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: client-side vault encryption`.

### Task 4: Owner rules, passkeys, sessions

**Files:**
- Create: `src/worker/owner.ts`, `src/worker/session.ts`, `src/worker/routes/auth.ts`
- Modify: `src/worker/index.ts` (mount `/api/auth`, protect `/api/*` except `/api/health` and `/api/auth/*`)
- Test: `test/worker/owner.test.ts`, `test/worker/auth.test.ts`

**Interfaces:**
- Consumes: `Env`, the D1 tables from Task 1.
- Produces:
  - `canRegister(state: { ownerExists: boolean }, input: { setupSecret?: string; deviceCode?: string }, env: { SETUP_SECRET: string }, deviceCodeValid: boolean): { ok: true } | { ok: false; reason: 'setup-secret' | 'device-code' }`. It is pure and compares the secret in constant time.
  - `createSession(db, now?: Date): Promise<string>` (30 days), `requireAuth` Hono middleware → 401 `{ error: 'unauthenticated' }`
  - Routes (JSON):
    - `GET /api/auth/status` → `{ ownerExists: boolean, signedIn: boolean }`
    - `POST /api/auth/register/options` `{ setupSecret? , deviceCode? }`
    - `POST /api/auth/register/verify`
    - `POST /api/auth/login/options`
    - `POST /api/auth/login/verify`
    - `POST /api/auth/device-code` (auth required) → `{ code }`, 8 characters, valid 10 minutes, single use
    - `POST /api/auth/logout`
  - Cookie: `session`, `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000`.
- Use `@simplewebauthn/server` with `rpID = env.RP_ID`, `origin = env.RP_ORIGIN`, and `userVerification: 'required'`. Store challenges in `challenges` for 5 minutes, deleted on use.

- [ ] **Step 1: Write failing tests:**
  - `canRegister` refuses with no owner and the wrong secret (`setup-secret`) and allows the right secret.
  - With an owner and no valid code, it refuses (`device-code`), even when the right setup secret is given.
  - With an owner and a valid code, it allows.
  - Route tests: `GET /api/keys` with no cookie → 401 `{ error: 'unauthenticated' }`. An expired session row → 401. `POST /api/auth/device-code` with no session → 401. A device code used twice → the second use is refused.
- [ ] **Step 2:** Run `npx vitest run test/worker`. Expected: FAIL.
- [ ] **Step 3:** Implement `owner.ts`, `session.ts`, and `routes/auth.ts`. For the full passkey ceremony, test only the gating logic and the 401 behaviour; the browser handshake is checked by hand in Task 6.
- [ ] **Step 4:** Run `npx vitest run test/worker`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: single-owner passkey login and sessions`.

### Task 5: Data API: vault meta, keys, accounts

**Files:**
- Create: `src/worker/routes/vault.ts`, `src/worker/routes/keys.ts`, `src/worker/routes/accounts.ts`
- Modify: `src/worker/index.ts`
- Test: `test/worker/data.test.ts` (use a helper that inserts a session row and sets the cookie)

**Interfaces:**
- Consumes: `requireAuth`, `ApiKeyRow`, `AccountRow`, `parseCsv`/`mergeAccounts` types.
- Produces (all require auth):
  - `GET /api/vault` → `{ salt, checkValue } | null`. `PUT /api/vault` only when it is empty (409 if already set).
  - `GET /api/keys` → `ApiKeyRow[]`. `POST /api/keys {provider,type,ciphertext}` → row. `PUT /api/keys/:id` (any subset). `DELETE /api/keys/:id`.
  - `GET /api/accounts` → `AccountRow[]`, sorted by name with no case. `POST`, `PUT /:id`, `DELETE /:id`. `POST /api/accounts/import` with a body of `ParsedRow[]` → `{ created, updated }`, applying `mergeAccounts` on the server.
- Validation: `type` is in `KeyType`, `method` is in `SignInMethod`, `ciphertext` matches `^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$`, and `provider`/`name` are non-empty. Anything else → 400.

- [ ] **Step 1: Write failing tests:**
  - A key round-trip with a valid ciphertext. A POST with plain text `sk-123` as the ciphertext → 400.
  - A second `PUT /api/vault` → 409.
  - Account CRUD.
  - Importing the same rows twice → the second call gives `{ created: 0, updated: n }`.
  - An unknown method → 400.
- [ ] **Step 2:** Run `npx vitest run test/worker/data.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with prepared D1 statements and `crypto.randomUUID()` ids.
- [ ] **Step 4:** Run `npx vitest run`. Expected: all PASS.
- [ ] **Step 5:** Commit: `feat: vault, keys and accounts API`.

### Task 6: App shell: setup, unlock, lock, tabs

**Files:**
- Create: `src/web/index.html`, `src/web/main.ts`, `src/web/styles.css`, `src/web/api.ts`, `src/web/lock.ts`, `src/web/screens/setup.ts`
- Test: `test/web/lock.test.ts`

**Interfaces:**
- Consumes: Task 3 vault functions, the Task 4/5 routes, and `@simplewebauthn/browser` (`startRegistration`, `startAuthentication`).
- Produces:
  - `api<T>(path: string, init?: RequestInit): Promise<T>`. On 401 it calls `onUnauthenticated()`, which shows the passkey screen.
  - `shouldLock(lastActiveMs: number, nowMs: number): boolean`, which is true when more than `300_000` ms have passed.
  - `mountTabs(root: HTMLElement, vaultKey: CryptoKey): void`, with two tabs: "API Keys" and "Auth Tracker".

Screen flow in `main.ts`:
1. No owner → "First setup": setup secret field + "Create passkey" button.
2. Owner exists but not signed in → "Unlock with passkey" button, plus a small "Add this device" link (device code + create passkey).
3. Signed in with no vault → "Create vault password" (shown twice). The warning text is exactly: **"If you forget this password and no device is still unlocked, your saved API keys can't be recovered."** After that, call `createVault` → `PUT /api/vault` → `saveDeviceKey`.
4. Signed in with a vault but no device key → "Enter vault password" → `unlockVault`. On `null`, show "Wrong vault password" and store nothing.
5. Ready → tabs.

When the page becomes visible and `shouldLock` is true, show the passkey prompt (`startAuthentication`) before the tabs. The Settings menu holds "Add a device" (shows the code) and "Sign out" (logout + `clearDeviceKey`).

- [ ] **Step 1: Write the failing test** for `shouldLock`: 299,999 ms → false and 300,001 ms → true.
- [ ] **Step 2:** Run `npx vitest run test/web/lock.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `lock.ts`, `api.ts`, `setup.ts`, and `main.ts`. The layout is mobile-first, uses system fonts, has CSS colour variables for light and dark (`prefers-color-scheme`), and buttons at least 44 px tall.
- [ ] **Step 4:** Run `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Check by hand.** Run `npx wrangler d1 migrations apply DB --local`, `npm run build`, and `npx wrangler dev`. At `http://localhost:8787`, first setup with the local `SETUP_SECRET` from `.dev.vars` works. Creating the vault password works. Reloading after 5 minutes asks for the passkey. Deleting the session row in D1 and then clicking anything shows the passkey screen, not a blank page.
- [ ] **Step 6:** Commit: `feat: app shell with setup, unlock and auto-lock`.

### Task 7: API Keys tab

**Files:**
- Create: `src/web/screens/keysTab.ts`
- Test: `test/web/keysTab.test.ts` (logic only)

**Interfaces:**
- Consumes: `api`, `encryptKey`/`decryptKey`, `normalizeProvider`/`providerKey`.
- Produces: `renderKeysTab(el: HTMLElement, vaultKey: CryptoKey): void`, `groupByProvider(rows: ApiKeyRow[]): { provider: string; rows: ApiKeyRow[] }[]` (sorted by provider without case), `providerButtons(rows: ApiKeyRow[]): string[]` (one per `providerKey`, using the first saved display name).

UI: a search box that filters providers as you type. Each group header is the provider. Each row shows the type badge (`Secret`/`Public`), the date added, and a **Copy** button (decrypt → `navigator.clipboard.writeText`). On success it shows "Copied" for 2 s. On failure it shows "Couldn't copy" and never shows the key. After 60 s, it clears the clipboard by writing `''`, with errors ignored. "+ Add" opens a sheet with provider buttons (`providerButtons`) + "New provider" text, a Secret/Public toggle, and a password-type key field. Save encrypts and POSTs. Each row also has Edit (provider/type, or a new key) and Delete, with a confirm.

- [ ] **Step 1: Write failing tests:** `providerButtons` on rows `['OpenAI','openai ',' Stripe']` → `['OpenAI','Stripe']`. `groupByProvider` puts both OpenAI rows in one group.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Check by hand** in `wrangler dev`. Add "OpenAI / Secret / sk-test". The key text never appears in the page, and searching the DOM for `sk-test` finds nothing. Copy then paste gives `sk-test`. The D1 row's `ciphertext` starts with `v1.`. The next add shows an "OpenAI" button.
- [ ] **Step 6:** Commit: `feat: API Keys tab`.

### Task 8: Auth Tracker tab

**Files:**
- Create: `src/web/screens/accountsTab.ts`
- Test: `test/web/accountsTab.test.ts` (logic only)

**Interfaces:**
- Consumes: `api`, `nameFromUrl`, `toCsv`/`parseCsv`, `AccountRow`, `SignInMethod`.
- Produces: `renderAccountsTab(el: HTMLElement): void`, `stats(rows: AccountRow[]): { total: number; googlePct: number; passkeys: number }` (`googlePct` is rounded to a whole number, and is 0 when empty), `filterAccounts(rows, query): AccountRow[]` (case-insensitive match on name, url, email), `letterIndex(rows): string[]` (first letters present, non-letters grouped under `#`), `knownEmails(rows): string[]` (unique and sorted).

UI: a stats row at the top ("40 accounts · 60% Google · 3 passkeys"). A live search box. An A–Z bar (letters not present are dimmed) that scrolls to that letter. Each row shows the name, email, and a method badge. Tapping a row opens a detail sheet with **Copy email**, **Open website** (`window.open(url, '_blank', 'noopener')`), Edit, and Delete (with a confirm). The add/edit sheet has a link field (on paste/blur it fills the name if empty, using `nameFromUrl`), a name field, email chips from `knownEmails` plus a text field, and method buttons. The menu has **Export CSV** (download `authtracker-YYYY-MM-DD.csv`) and **Import CSV** (file picker → `parseCsv` → `POST /api/accounts/import` → show "N added, M updated", or the `CsvError` line message).

- [ ] **Step 1: Write failing tests:**
  - `stats` of 5 rows (3 google, 1 passkey) → `{ total: 5, googlePct: 60, passkeys: 1 }`. `stats([])` → `googlePct: 0`.
  - `filterAccounts(rows,'netf')` finds Netflix.
  - `letterIndex` with `'1Password'` → contains `'#'`.
  - `knownEmails` removes duplicates.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run`. Expected: PASS.
- [ ] **Step 5: Check by hand.** Paste `https://www.netflix.com/login` and the name becomes "Netflix". Typing "netf" filters. Export and then import the same file → "0 added, N updated".
- [ ] **Step 6:** Commit: `feat: Auth Tracker tab`.

### Task 9: Installable app, recovery, deploy

**Files:**
- Create: `src/web/public/manifest.webmanifest`, `src/web/public/sw.js`, `src/web/public/icon-192.png`, `src/web/public/icon-512.png`, `scripts/reset-owner.sql`, `README.md`
- Modify: `src/web/index.html` (manifest link, theme-color, register the service worker)

**Interfaces:**
- Manifest: `name` "AuthTracker", `display` "standalone", `start_url` "/".
- `sw.js`: caches the app shell only. It never caches `/api/*` responses.
- `scripts/reset-owner.sql`: `DELETE FROM credentials; DELETE FROM sessions; DELETE FROM device_codes; DELETE FROM challenges;`. It leaves `vault`, `api_keys`, and `accounts` untouched.

- [ ] **Step 1:** Add the manifest, icons (a simple generated key/shield icon), and the service worker. Register it in `main.ts`.
- [ ] **Step 2:** Write `README.md` for a beginner, with these sections: local development, first deploy (`wrangler d1 create`, migrations apply `--remote`, `wrangler secret put SETUP_SECRET`, set `RP_ID`/`RP_ORIGIN` to the workers.dev host, `npm run deploy`), adding the app to the home screen, and **recovery** (`wrangler d1 execute DB --remote --file scripts/reset-owner.sql` + a new `SETUP_SECRET`). It repeats the vault password warning and says the domain must be final before the first passkey.
- [ ] **Step 3:** Run `npx vitest run && npm run build`. Expected: all tests pass and the build succeeds.
- [ ] **Step 4: Check by hand:** Chrome DevTools → Application shows a valid manifest and an active service worker. The Network tab shows `/api/keys` is not served from the service worker.
- [ ] **Step 5:** Commit: `feat: installable app, recovery script, README`.
- [ ] **Step 6:** The deploy (`npm run deploy`) is done together with the owner. It needs their Cloudflare login and their own `SETUP_SECRET`.
