# Developer credentials: problems, proven solutions, and what AuthTracker should add

Date: 2026-11-25
Scope: research only. No code was changed.
Inputs: `docs/superpowers/specs/2026-10-31-authtracker-design.md` and `migrations/0001_init.sql` (today `api_keys` = provider, type, ciphertext, created_at).

## 1. Summary

1. Real providers don't hand out "one key". They hand out **sets**: an ID plus a secret, a public key plus a secret key, a webhook secret, a test set and a live set [1][18][24][26].
2. Many secrets are **shown only once**. If you lose them you must make a new one [1][5][7][13][18][27][28].
3. Keys **expire or get revoked without much warning**: GitHub tokens, Google "Testing" refresh tokens (7 days), Anthropic keys, unused Google OAuth clients (6 months) [3][12][13][20].
4. Leaks are huge and growing: about 28.6 million new secrets hit public GitHub in 2025, and 64% of secrets found valid in 2022 still worked four years later [9]. GitHub counted 39 million leaks in 2024 [10].
5. The fix every serious tool uses is **metadata around the secret**: environment, owner, expiry, where it is used [8][31][34].
6. For logins, the big pains are "which account?", lost 2FA, and recovery. GitHub cannot restore an account if 2FA and all recovery options are lost [41].
7. Top must-haves for AuthTracker: Provider → many credentials; a kind and an environment for each; expiry dates; a link to the login account; a "where used" note.
8. Keep out: passwords, TOTP seeds, autofill, teams, and sending keys to providers to "test" them.

## 2. Credential types by provider

"Shown once" means the provider says you can't see the secret again after creating it.

| Provider | Credential parts (realistic fields) | Test/live or env split | Expiry | Where to create / rotate |
|---|---|---|---|---|
| **Stripe** | Publishable key `pk_…` (safe in the browser); secret key `sk_…`; restricted key `rk_…` (you pick permissions; Stripe recommends it over `sk_`); organisation key `sk_org_…`; **webhook signing secret** per endpoint (separate from API keys) [1]. A live secret you create yourself is shown once [1]. | Sandbox keys `pk_test_`/`sk_test_`/`rk_test_`; live keys `pk_live_`/`sk_live_`/`rk_live_`. Each mode has its own keys and objects [1]. | Optional. You can expire or rotate. On rotate, old and new keys both work for up to 7 days [1]. | https://dashboard.stripe.com/apikeys ; webhooks: https://dashboard.stripe.com/webhooks [1] |
| **OpenAI** | API key; separate Admin API key; organisation ID and project ID (sent as `OpenAI-Organization` / `OpenAI-Project` headers when you belong to several) [19]. | By project (not test/live). | Not stated on the page read. Revoked keys stop within seconds [19]. | https://platform.openai.com/settings/organization/api-keys ; IDs: https://platform.openai.com/settings/organization/general [19] |
| **Anthropic (Claude)** | Key `sk-ant-api…`; type: personal, service account, or legacy workspace key; workspace ID `wrkspc_…` (needed if the key isn't scoped to one workspace) [20]. | By workspace. Anthropic suggests workspaces to "separate environments" [20]. | Chosen at creation: 3 h, 1 d, 7 d, 30 d, custom, or Never. Can't be changed later. Email warning 7 days before (if lifetime ≥ 14 days) [20]. | https://platform.claude.com/settings/keys [20] |
| **Google Cloud / Firebase** | (a) **API key** (string starting `AIza` in the docs example), with API and app restrictions [15]. (b) **OAuth client**: client ID + client secret. The secret is shown only at creation since 2025 [13][14]. (c) **Service account key**: a JSON file with a private key [16]. Firebase API keys are *not* secret [17]. | By project. | API keys: none, rotate by hand [15]. OAuth clients unused for 6 months are deleted [13]. "Testing" apps get refresh tokens that expire in 7 days [12]. SA keys: optional expiry [16]. | https://console.cloud.google.com/apis/credentials [15] |
| **AWS** | Access key ID (e.g. `AKIA…`) + secret access key. Both are needed. Secret shown only at creation. Max 2 keys per user [18]. Region is a separate setting (not part of the key). | By account / IAM user. | None by default. AWS says to prefer temporary credentials (roles) [18]. | IAM console → user → Security credentials [18] |
| **GitHub** | Fine-grained PAT (one resource owner, chosen repos and permissions) or classic PAT (scopes, all repos you can reach) [2]. GitHub App: App ID, client ID/secret, and private key `.pem` (downloaded once, up to 25 per app) [5]. | By owner (personal vs org) [2]. | PATs: you choose. Fine-grained 1–366 days or none (orgs can force a maximum) [2]. Unused tokens are revoked after 1 year. Tokens pushed to public repos are auto-revoked [3]. Email before expiry [4]. App keys never expire [5]. | https://github.com/settings/personal-access-tokens/new [2] |
| **Supabase** | Publishable `sb_publishable_…` (browser-safe); secret `sb_secret_…` (server only, bypasses Row Level Security); legacy `anon` and `service_role` JWT keys [21]. Database password and connection string: not covered on the page read. | By project. | Legacy keys stay valid until disabled [21]. | Project → Settings → API Keys [21] |
| **Neon** | Connection string = role + password + host (`ep-…`, plus `-pooler` for pooled) + database + `sslmode` [22]. | **Each branch has its own host**, so dev/prod branches mean different strings [22]. | Not stated. | Neon Console → Connect [22] |
| **Cloudflare** | API token (scoped to accounts/zones, Read/Edit). Shown once. User tokens vs account tokens [7]. Global API Key: one per user, full power, "not recommended for new customers". New keys use prefix `cfk_` [6]. | By account / zone. | Tokens: optional expiry and IP filter. Global key: no limits [6][7]. | My Profile → API Tokens (user) or Manage Account → API Tokens (account) [7] |
| **Twilio** | Account SID + Auth Token; or API key SID + API key secret (Main / Standard / Restricted keys). Keys are region-specific [23][24]. Separate **test** Account SID and Auth Token exist [24]. | Test credentials vs live; subaccounts [24]. | Not stated. Secondary Auth Token used for rotation (details not read) [24]. | Twilio Console → API keys [25] |
| **Clerk** | Publishable `pk_test_`/`pk_live_`; secret `sk_test_`/`sk_live_`; webhook signing secret; JWT public key [26]. | Development instance vs production instance [26]. | Not stated. | Clerk Dashboard → API keys [26] |
| **Auth0** | Domain + client ID + client secret (*unverified*: the docs page returned 404). | Usually separate tenants per environment (*unverified*). | *Unverified*. | Auth0 Dashboard → Applications (*unverified*) |
| **Resend** | API key with a permission level, optionally limited to one domain. Value can't be viewed after creation [27]. Prefix `re_` is *unverified*. | Not stated. | Not stated. | Resend Dashboard → API Keys [27] |
| **Vercel** | Access token scoped to Full Account, a team, or one project. Shown once [28]. | By team / project. | You pick an expiry when creating it [28]. | Personal Account Settings → Tokens [28] |

**What this means for the data model.** One "credential" realistically has: a **kind** (secret key, publishable key, client ID, client secret, webhook secret, token, access key ID + secret, connection string, private key/PEM, JSON file), an **environment** (test/live, or dev/staging/prod, or a Neon branch), an **account/org/project/workspace** it belongs to, an optional **expiry**, optional **scope** notes, and a **dashboard URL**. Some parts are not secret at all (client IDs, publishable keys, Firebase keys, org/project IDs) [1][17][19][21].

## 3. Problems developers face — API keys and secrets

Each problem: what happens → evidence → how tools solve it.

**3.1 Keys leak into git and chat.**
- Evidence: 28,649,024 new secrets on public GitHub in 2025, +34% [9]. GitHub found 39 million leaks in 2024 and says leaked secrets can be "exploited in seconds" [10]. About 28% of leaks happen only outside code, in chat and ticket tools [9]. AI-service secret leaks grew 81% [9].
- Tools: GitHub push protection blocks pushes that contain secrets. It is on by default for your pushes to public repos [11]. dotenvx encrypts `.env` so only the encrypted file is committed [38]. 1Password `op run` keeps only *references* (`op://vault/item/field`) in the env file [29].

**3.2 Leaked keys stay valid for years.**
- Evidence: 64% of secrets confirmed valid in 2022 were still exploitable four years later [9]. GitGuardian says teams avoid rotating because they fear outages [9].
- Tools: OWASP says on a leak: revoke first, then rotate, then clean up, then check logs [8]. Stripe gives a 7-day overlap on rotation, so nothing breaks [1]. GitHub suggests several App keys so you can rotate without downtime [5].

**3.3 Secrets are shown only once and then lost.**
- Evidence: Stripe live secrets you create [1], AWS secret access keys [18], GitHub App `.pem` [5], Cloudflare tokens [7], Vercel tokens [28], Google OAuth client secrets since 2025 [13][14], Resend keys [27]. If lost, you must make a new one and redeploy [1][18].
- Tools: Stripe asks you to type a note of **where you stored the key** right after creating it [1]. 1Password's browser extension offers to save API keys when you create them [30].

**3.4 Keys expire or get revoked silently.**
- Evidence: GitHub revokes tokens unused for a year and tokens pushed to public repos [3]. Google "Testing" apps get refresh tokens that die after 7 days [12]. Google deletes OAuth clients after 6 months without use [13]. Anthropic keys can expire, and short-lived ones get no warning email [20]. Stripe can limit a key not used for payouts in 180 days [1].
- Tools: 1Password Watchtower flags API credentials that expire within 3 months [31]. Anthropic shows expiry in its console and API [20]. OWASP says record expiry dates [8].

**3.5 Forgetting which account, org, project, or workspace a key belongs to.**
- Evidence: OpenAI needs org and project IDs when you belong to several orgs [19]. Anthropic keys without a workspace need a workspace ID, or the call fails [20]. GitHub fine-grained tokens are tied to one owner [2]. Stripe test and live data never mix [1].
- Tools: OWASP says to keep metadata for each secret: owner, purpose, type, expiry, and which systems use it [8]. Doppler groups secrets as project → environment → config [34].

**3.6 Test vs live mix-ups.**
- Evidence: Stripe and Clerk use the same names for test and live keys and only the prefix differs (`pk_test_` vs `pk_live_`) [1][26]. Clerk warns that pulling prod keys the wrong way overwrites dev keys [26].
- Tools: Doppler gives every project `dev`, `stg`, and `prd` configs by default [34]. dotenvx uses one file and one private key per environment (`DOTENV_PRIVATE_KEY_PRODUCTION`) [38].

**3.7 Not knowing where a key is used (which project, `.env`, or deployment).**
- Evidence: OWASP lists "which systems use it" as key metadata [8]. Stripe suggests checking a key's request logs before expiring it [1].
- Tools: Doppler and Infisical push secrets to deploy targets, so the tool *is* the source [35][33]. A solo dev with no such tool needs at least a written note.

**3.8 Copying keys between `.env` files by hand.**
- Evidence: Stripe, AWS, and Anthropic all say to load keys from environment variables or a vault, not code [1][18][20]. Clerk ships a CLI (`clerk env pull`) to write `.env` correctly [26].
- Tools: `op run --env-file` [29], `doppler run -- npm start` [33], `dotenvx run` [38]. They inject secrets into one process instead of copy-paste.

**3.9 Too much power in one key.**
- Evidence: Stripe recommends restricted keys over secret keys [1]. Cloudflare's Global API Key has all of the user's permissions [6]. Google says unrestricted API keys are insecure [15]. AWS says not to create root access keys [18].
- Tools: Provider-side scoping. AuthTracker can only *remind* you of the scope by storing it as a note.

**3.10 Sharing with collaborators.**
- Evidence: Stripe says not to share keys by email or chat [1]. Google says not to pass service account keys between users [16].
- Tools: Bitwarden Secrets Manager has machine accounts and end-to-end encryption [32]. Doppler and Infisical have team access [33][35]. **Out of scope for AuthTracker (single owner).**

**3.11 Billing and usage tied to a key.**
- Evidence: OpenAI headers decide "where usage is counted" [19]. Anthropic workspaces "control spend" [20].
- Tools: None of the managers read here track spend. A note saying "billed to org X" is enough.

## 4. Problems — multi-account logins

**4.1 Which email or SSO did I use here?**
- Evidence: Google lets you stay signed in to several accounts. When it can't tell which one you mean, it uses your *default* account's settings [43]. Sites using Sign in with Google identify you by a hidden account ID (`sub`), not your email, because the email can change [45]. So "same email, different Google account" really is a different login.
- Tools: password managers store one item per login. AuthTracker already covers this (email + method).

**4.2 Personal vs work/org accounts (for example GitHub).**
- Evidence: GitHub recommends one personal account for all work and says two or more accounts raise the chance of leaking internal code [39]. People who keep two must use separate tokens or SSH keys per account [48].
- Tools: AuthTracker can store which account owns which org or workspace.

**4.3 Passkeys live on some devices and not others.**
- Evidence: synced passkeys move across your devices. Device-bound passkeys stay on one authenticator, like a security key [42]. Google tells you to repeat passkey setup on each device [44].
- Tools: Watchtower flags sites that support passkeys where you have none saved [31].

**4.4 2FA and recovery codes: where are they?**
- Evidence: GitHub gives 16 single-use recovery codes and tells you to keep them in a password manager or print them [40]. If you lose 2FA *and* all recovery options, GitHub Support won't restore access: you have "permanently lost access" [41]. TOTP works through a shared secret that must sit in "a secure area" [46].
- Tools: Watchtower flags sites that support 2FA where you haven't set it up [31]. Password managers can hold TOTP seeds (see §6 "Don't build").

**4.5 Account recovery when the email is lost.**
- Evidence: Google says to set backup verification methods before signing out [43]. GitHub falls back on verified devices, SSH keys, or PATs for a recovery request [41].
- Tools: no tool fixes this. Writing down *which* recovery email and phone each account uses helps.

**4.6 Team vs personal workspace, and who pays.**
- Evidence: Vercel tokens can be for the full account, a team, or a project [28]. Anthropic and OpenAI split usage by workspace or project [19][20]. *I found no primary source on "billing owner" confusion. Treat this as the owner's own experience.*
- Tools: none specific.

## 5. What existing tools do (single-developer view)

- **1Password**: an "API Credential" item with key name, credential, and hostname [30]. Separate SSH Key, Database, and Server items [30]. `op run` turns `op://` references in an env file into env vars for one command, and masks output by default (*masking default inferred, not stated*) [29]. Watchtower flags expiring API credentials (3 months ahead), missing 2FA, missing passkeys, and plaintext secrets on disk [31]. API Credential "expires / valid from" fields appear only in community sources (*unverified*).
- **Bitwarden Secrets Manager**: projects, secrets, machine accounts, access tokens. Encryption happens on the client, so Bitwarden can't read secrets [32]. Free plan exists, limits not read [32].
- **Doppler**: project → environments (`dev`/`stg`/`prd` by default) → branch configs that override the root [34]. `doppler run -- cmd` injects env vars [33]. Activity logs and rollback [33]. Hosted by Doppler, so not end-to-end encrypted (*not verified either way*).
- **Infisical**: open source and self-hostable [35]. Every change makes a new version you can restore [36]. Secret scanning [35]. Encryption model not checked (*unverified*).
- **HashiCorp Vault (KV v2)**: versioned key-value secrets with soft delete (recoverable) vs destroy (permanent) [37]. Too heavy for one person.
- **dotenvx**: encrypts each value in `.env` with a public key. The private key stays in `.env.keys` or a vault. One key per environment file [38].
- **GitHub secret scanning / push protection**: blocks secret pushes before they land. On by default for your pushes to public repos [11]. Auto-revokes GitHub tokens found in public repos [3].
- **Chrome / Google Password Manager**: stores passwords and syncs passkeys (passkeys stored per device; iPhone uses iCloud Keychain) [44]. Not built for API keys (*no primary source found for API-key features*).

**What matters for one developer:** (1) one place for everything, (2) environment labels, (3) expiry reminders, (4) "where used" notes, (5) easy injection or copy into `.env`, (6) versions so rotation isn't scary. Teams, access policies, and syncs to deploy targets are enterprise features.

## 6. Recommended features for AuthTracker

Principles kept: single owner, no passwords stored, secrets end-to-end encrypted, simple and fast.
Effort: S = under a day, M = a few days, L = a week or more.

**One design note first.** Today `provider` and `type` are plain text in D1 (`migrations/0001_init.sql`). New fields like account email, project name, environment, and "where used" tell an attacker *what you have*. My recommendation: keep only the **provider name** in plain text. Put everything else (label, kind, environment, notes, expiry, value) into the **encrypted blob**, and search on the device after unlocking. There are only tens or hundreds of keys, so this stays fast.

### Must-have

| # | Feature | What it is | Problem solved | Effort | Security caveat |
|---|---|---|---|---|---|
| M1 | **Provider → many credentials** | A provider card holding a list of credentials. Each credential has a label, **kind** (secret key, publishable key, restricted key, client ID, client secret, webhook secret, token, access key ID, connection string, private key/PEM, other), and value. | §2 credential sets [1][18][24][26]. | M (schema migration + UI) | Migrate old rows: type "Secret"/"Public" → kind. Keep it one tap to copy. |
| M2 | **Environment tag** | test / live, or dev / staging / prod, with colours (live = red). Auto-suggest from known prefixes: `sk_live_`, `pk_test_`, `rk_`, `sk_org_` [1]; `pk_live_`/`sk_test_` (Clerk) [26]; `sb_secret_`/`sb_publishable_` [21]; `sk-ant-api` [20]; `cfk_` [6]. | §3.6 test/live mix-ups. | S | Detect in the browser *before* encrypting. Never send the value anywhere. |
| M3 | **Show public parts, hide secret parts** | Publishable keys, client IDs, account SIDs, org/project IDs can be shown in full. Secrets stay copy-only but show the **last 4 characters**, like Google's console does [13]. | Telling keys apart. Today the spec forbids showing anything. | S | Last 4 characters are a small leak. Accepted practice [13]. Public kinds are safe to show [1][17][21]. |
| M4 | **Expiry date + "expiring soon" list** | An optional expiry date per credential. A banner for anything within 30 days or past due. | §3.4 silent expiry [3][12][20]. Watchtower does the same [31]. | S | Expiry date lives in the encrypted blob, so reminders are computed in the app (no server emails). |
| M5 | **Link to login account** | Each provider points to an Auth Tracker entry (email + sign-in method) and has an "org / project / workspace" text field. | §3.5 "which account owns this key?" and §4.1. | S–M | Auth Tracker data isn't end-to-end encrypted today. Store the *link* inside the encrypted blob. |
| M6 | **"Where used" and notes** | Free text per credential: "Project X, `.env.local`, Vercel prod". | §3.7 and Stripe's own advice to note where a key is stored [1]. OWASP metadata [8]. | S | Encrypted. |

### Should-have

| # | Feature | What it is | Problem solved | Effort | Security caveat |
|---|---|---|---|---|---|
| S1 | **Provider templates** | Picking "Stripe" pre-fills empty slots: publishable / secret / webhook secret × test / live. Also templates for AWS, Twilio, Clerk, Google OAuth, Supabase, Neon. Each has a dashboard link (table in §2). | Faster adding. Fewer missing pieces. | M | Templates are plain data. No risk. |
| S2 | **Env-var name + "copy as `.env`"** | Each credential gets an env-var name (`STRIPE_SECRET_KEY`). One button copies a whole environment as `.env` lines. | §3.8 copying between `.env` files [29][33][38]. | M | Puts several secrets on the clipboard at once. Use the existing clipboard-clear idea and warn before copying live sets. |
| S3 | **Rotation helper** | "Replace key" keeps the old value as "previous" with a date. Shows "rotated on". Reminds you to delete the old one after N days (Stripe's overlap is 7 days [1]). | §3.2 fear of rotating [9]. Versions like Infisical [36]. | M | Old values are still secrets. Encrypt them and delete them for real at the end. |
| S4 | **Multi-line / file values** | Store a PEM private key or a service account JSON as one value [5][16]. | Google and GitHub App credentials don't fit one line. | S–M | Bigger blobs. Set a size cap (for example 16 KB). Google prefers *not* using SA keys at all [16]. |
| S5 | **Auth Tracker: 2FA and recovery info (no secrets)** | Fields: 2FA type (authenticator app, SMS, passkey, security key, none), "recovery codes stored at: …" (a *location*, not the codes), recovery email/phone, which devices have a passkey. Allow more than one sign-in method per site. | §4.3, §4.4, §4.5 [40][41][42]. | S–M | Stays within "no passwords". The location text is low risk. |
| S6 | **Auth Tracker: workspace / org / billing owner field** | "Personal vs team X; billed to card on account Y". | §4.2 and §4.6. | S | None. |
| S7 | **Encrypted backup export** | Download all credentials as one file encrypted with the vault password. | OWASP says keep encrypted, tested backups [8]. The spec says keys are lost if the vault password is forgotten. | M | Same strength as the vault password. Never export plain text by default. |

### Nice-to-have

| # | Feature | What it is | Problem solved | Effort | Security caveat |
|---|---|---|---|---|---|
| N1 | **Scope note** | Text for permissions ("read-only repo X", "Stripe RAK: charges write"). | §3.9 [1][2]. | S | Encrypted. |
| N2 | **Leak checklist** | A "This key leaked" button that shows OWASP's order (revoke → rotate → clean up → check logs) and the provider's rotate link [8]. | §3.2. | S | Advice only. No network calls. |
| N3 | **Recovery codes stored encrypted (opt-in)** | Allow a "recovery codes" kind in the encrypted vault. | §4.4 when there's no other safe place. | S | **Owner decision.** Recovery codes act like a second factor. They aren't passwords, so the strict rule isn't broken, but the spirit ("no login secrets") is stretched. If the vault is opened, an attacker still needs your password, so the risk is limited. Off by default. |
| N4 | **Passkey/2FA coverage stats** | Extend the stats bar: "% of accounts with 2FA", "accounts with no recovery written down". | Like Watchtower [31]. | S | None. |

### Don't build

| Feature | Why not |
|---|---|
| Storing passwords | Breaks the core rule in the spec. |
| **TOTP seeds / code generator** | Turns AuthTracker into an authenticator and a much bigger target. RFC 6238 requires the seed to sit in "a secure area" [46]. A phone authenticator app does this better. Also stretches "no login secrets". |
| "Test this key" (calling the provider's API) | Sends live secrets over the network from the browser. Some providers block it on purpose (Anthropic needs a "dangerous direct browser access" header) [20]. Adds CORS and logging risk. |
| Automatic rotation through provider APIs | Needs admin keys with even more power. Large effort. Contradicts least privilege [1][8]. |
| CLI / `op run`-style injection | Needs a local agent that holds the vault key outside the browser. L effort. "Copy as .env" (S2) covers most of the value. |
| Sharing, teams, machine accounts | Out of scope (single owner) [32]. |
| Secret scanning of your repos | GitHub push protection already does this for free on public repos [11]. Link to it instead. |
| Browser autofill / extension | A non-goal in the spec. |

## 7. Sources

1. Stripe — API keys. https://docs.stripe.com/keys
2. GitHub Docs — Managing your personal access tokens. https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
3. GitHub Docs — Token expiration and revocation. https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/token-expiration-and-revocation
4. GitHub Changelog — Expiration options for personal access tokens (2021). https://github.blog/changelog/2021-07-26-expiration-options-for-personal-access-tokens/
5. GitHub Docs — Managing private keys for GitHub Apps. https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps
6. Cloudflare Docs — API keys (Global API Key). https://developers.cloudflare.com/fundamentals/api/get-started/keys/
7. Cloudflare Docs — Create API token. https://developers.cloudflare.com/fundamentals/api/get-started/create-token/
8. OWASP — Secrets Management Cheat Sheet. https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html
9. GitGuardian — The State of Secrets Sprawl 2026. https://www.gitguardian.com/state-of-secrets-sprawl-report-2026
10. GitHub Blog — GitHub found 39M secret leaks in 2024. https://github.blog/security/application-security/next-evolution-github-advanced-security/
11. GitHub Docs — About push protection. https://docs.github.com/en/code-security/secret-scanning/introduction/about-push-protection
12. Google Identity — Using OAuth 2.0 to access Google APIs (refresh token expiration). https://developers.google.com/identity/protocols/oauth2
13. Google Developers Blog — Usability and safety updates to Google Auth Platform (2025-04-28). https://developers.googleblog.com/en/usability-and-safety-updates-to-google-auth-platform/
14. Google Cloud Help — Manage OAuth clients. https://support.google.com/cloud/answer/6158849
15. Google Cloud — Manage API keys. https://docs.cloud.google.com/docs/authentication/api-keys
16. Google Cloud — Best practices for managing service account keys. https://docs.cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys
17. Firebase — Learn about using and managing API keys. https://firebase.google.com/docs/projects/api-keys
18. AWS IAM — Manage access keys for IAM users. https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html
19. OpenAI — API reference overview (authentication). https://developers.openai.com/api/reference/overview
20. Anthropic — Authentication (Claude API). https://platform.claude.com/docs/en/manage-claude/authentication
21. Supabase — Understanding API keys. https://supabase.com/docs/guides/api/api-keys
22. Neon — Connect from any app. https://neon.com/docs/connect/connect-from-any-app
23. Twilio — API keys overview. https://www.twilio.com/docs/iam/api-keys
24. Twilio — Requests to Twilio (authentication). https://www.twilio.com/docs/usage/requests-to-twilio
25. Twilio — API keys in the Console. https://www.twilio.com/docs/iam/api-keys/keys-in-console
26. Clerk — Clerk environment variables. https://clerk.com/docs/guides/development/clerk-environment-variables
27. Resend — API keys introduction. https://resend.com/docs/dashboard/api-keys/introduction
28. Vercel — Access tokens. https://vercel.com/docs/accounts/access-tokens
29. 1Password Developer — Load secrets into the environment (`op run`). https://www.1password.dev/cli/secrets-environment-variables/
30. 1Password Support — Item categories. https://support.1password.com/item-categories/
31. 1Password Support — Watchtower. https://support.1password.com/watchtower/
32. Bitwarden — Secrets Manager overview. https://bitwarden.com/help/secrets-manager-overview/
33. Doppler — Accessing secrets (`doppler run`). https://docs.doppler.com/docs/accessing-secrets
34. Doppler — Branch configs. https://docs.doppler.com/docs/branch-configs
35. Infisical — Overview. https://infisical.com/docs/documentation/getting-started/overview
36. Infisical — Secret versioning. https://infisical.com/docs/documentation/platform/secret-versioning
37. HashiCorp Vault — KV secrets engine v2. https://developer.hashicorp.com/vault/docs/secrets/kv/kv-v2
38. dotenvx — README (encryption). https://github.com/dotenvx/dotenvx
39. GitHub Docs — Account management (concepts). https://docs.github.com/en/account-and-profile/concepts/account-management
40. GitHub Docs — Configuring 2FA recovery methods. https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/configuring-two-factor-authentication-recovery-methods
41. GitHub Docs — Recovering your account if you lose your 2FA credentials. https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/recovering-your-account-if-you-lose-your-2fa-credentials
42. passkeys.dev — Terms (synced vs device-bound passkeys). https://passkeys.dev/docs/reference/terms/
43. Google Account Help — Sign in to multiple accounts at once. https://support.google.com/accounts/answer/1721977
44. Google Account Help — Sign in with a passkey. https://support.google.com/accounts/answer/13548313
45. Google Identity — Sign in with Google: user ID (`sub`) guidance. https://developers.google.com/identity/gsi/web/guides/devices
46. IETF RFC 6238 — TOTP. https://datatracker.ietf.org/doc/html/rfc6238
47. NIST SP 800-57 Part 1 Rev. 5 — Recommendation for Key Management. https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final (general key-management guidance; cryptoperiod details not read, so not cited for specific claims)
48. GitHub Docs — About management of multiple accounts (read via search summary only). https://docs.github.com/enterprise-cloud@latest/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-your-personal-account/managing-multiple-accounts

### Not verified

- Auth0 credential fields and dashboard location (docs page returned 404).
- Twilio: whether the API key secret is shown only once (the Console flow says "copy … store it somewhere secure", which implies it but doesn't state it) and how the secondary Auth Token rotation works.
- Resend `re_` prefix. Stripe `whsec_` webhook prefix. GitHub `ghp_` / `github_pat_` prefixes. None were on the pages read, so the app should not rely on them for auto-detection until checked.
- How many days before expiry GitHub sends its warning email.
- OpenAI "project keys" as a separate key type. The reference page read doesn't describe them.
- 1Password API Credential "expires / valid from" fields (community sources only). Whether `op run` masks output by default (inferred).
- Infisical and Doppler encryption model (end-to-end or not).
- Supabase database password and connection string details.
- "Which account pays" (billing owner) confusion: no primary source found.
- NIST cryptoperiod guidance: not read in detail.
- GitGuardian figures come from GitGuardian's own landing page. The full PDF was not read.
