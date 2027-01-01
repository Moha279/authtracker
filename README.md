# AuthTracker

**A private, single-user vault for developer API keys, and a record of how you sign in to every account.** Works on desktop and phone. Self-hosted on your own computer or on your own Cloudflare account.

![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-4-e36002?style=flat-square&logo=hono&logoColor=white)
![Cloudflare Workers & D1](https://img.shields.io/badge/Cloudflare-Workers_%26_D1-f38020?style=flat-square&logo=cloudflare&logoColor=white)
![WebCrypto](https://img.shields.io/badge/WebCrypto-AES--256--GCM-0b1334?style=flat-square)
![Passkeys](https://img.shields.io/badge/Auth-WebAuthn_Passkeys-2557d6?style=flat-square)
![MCP](https://img.shields.io/badge/MCP-Zero--Secret_Tools-1b42b0?style=flat-square)

It answers two questions:

- **"Where is my Stripe test key?"** Open the app and tap **Copy**.
- **"Did I sign up with Google, GitHub, or email? Which address?"** Search the site name.

<p align="center">
  <img src="docs/images/tour.gif" alt="AuthTracker walkthrough: server-vs-browser encryption divider, client-side AES-256-GCM lock demo, login lookup, .env copy, and MCP zero-secret workflow" width="860">
</p>

<p align="center">
  <a href="docs/media/demo.mp4"><strong>Watch full-HD walkthrough (demo.mp4)</strong></a> ·
  <a href="docs/index.html"><strong>Interactive showcase (docs/index.html)</strong></a> ·
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#connect-ai-tools-mcp"><strong>MCP setup</strong></a>
</p>

## Contents

- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Features](#features)
- [What is encrypted and what is not](#what-is-encrypted-and-what-is-not)
- [Quick start](#quick-start)
- [Put it online with Cloudflare](#put-it-online-with-cloudflare)
- [Use it on your phone](#use-it-on-your-phone)
- [Connect AI tools (MCP)](#connect-ai-tools-mcp)
- [Backups and recovery](#backups-and-recovery)
- [Development](#development)

## Screenshots

| Desktop — Keys vault (light) | Mobile — Provider view (light) |
|:---:|:---:|
| <img src="docs/images/keys.webp" alt="AuthTracker desktop Keys tab showing providers, Needs attention list, and Stripe live and test keys with Copy buttons" width="600"> | <img src="docs/images/m-provider.webp" alt="AuthTracker mobile view showing the Stripe provider page with login, live, and test keys" width="220"> |

| Desktop — Logins tab (dark) | Interactive showcase — MCP zero-secret view |
|:---:|:---:|
| <img src="docs/images/app-logins-dark.webp" alt="AuthTracker desktop Logins tab in dark mode showing searchable account list and Stripe sign-in details" width="460"> | <img src="docs/images/landing-mcp.webp" alt="Zero-secret MCP workflow comparing redacted last-4 output seen by Claude Code with the full .env written on disk" width="460"> |

<details>
<summary>More views from the interactive showcase</summary>

| Server vs browser divider | Live client-side encryption |
|:---:|:---:|
| <img src="docs/images/landing-divider.webp" alt="Split view comparing readable provider entries on the left with AES-256-GCM ciphertext stored by the server on the right" width="460"> | <img src="docs/images/landing-lock.webp" alt="Interactive PBKDF2 600,000-round and AES-256-GCM encryption and decryption demo running in the browser" width="460"> |

| Login lookup | One-copy `.env` & expiry warnings |
|:---:|:---:|
| <img src="docs/images/landing-logins.webp" alt="Interactive login lookup showing Stripe sign-in via Google, email, 2FA, recovery codes, and workspace" width="460"> | <img src="docs/images/landing-env.webp" alt="Live and test .env copy panel with 60-second clipboard clear ring and Needs attention expiry list" width="460"> |

</details>

> All screenshots use synthetic demo data (`sam@example.com`, `demo_not_a_real_key_*`). Open [`docs/index.html`](docs/index.html) locally in a browser to drag the encryption divider, encrypt a made-up key in WebCrypto, search sample logins, and step through the MCP workflow.

## Architecture

Keys and provider metadata are encrypted inside your browser (or locally inside the MCP server when writing `.env` files). The server stores ciphertext and never receives your vault password.

```mermaid
flowchart LR
  subgraph Device["Your Device (Browser / PWA)"]
    UI["Keys & Logins UI"]
    Crypto["WebCrypto\nPBKDF2-SHA-256 (600k)\n+ AES-256-GCM"]
    IDB["IndexedDB\n(non-extractable key)"]
    UI --> Crypto
    Crypto --> IDB
  end

  subgraph Server["Self-Hosted Server (Node or Cloudflare Worker)"]
    API["Hono API\nPasskeys (WebAuthn)\n+ Hashed Sessions"]
    DB["SQLite / Cloudflare D1\n(ciphertext + plaintext logins\n& provider names)"]
    API --> DB
  end

  subgraph LocalMCP["Local AI Workflow (optional)"]
    Agent["Claude Code"]
    MCP["AuthTracker MCP\n(OS Keyring access code)"]
    EnvFile[".env file on disk\n(git-ignore checked)"]
    Agent -->|"names, metadata,\nlast 4 chars"| MCP
    MCP -->|"full values\ndirect to disk"| EnvFile
  end

  Crypto -->|"v1.iv.ciphertext"| API
  MCP <-->|"atk_ token (HTTPS/local)\ndecrypts locally"| API
```

## Features

**API keys**

- One provider holds many credentials: secret, publishable, webhook, client ID, token, connection string, private key and more.
- Each credential has an environment (live, test, prod, staging, dev), a `.env` name, notes, "used in" and an expiry date.
- Templates for Stripe, OpenAI, Anthropic, AWS, GitHub, Google OAuth, Supabase, Cloudflare and Clerk, plus custom providers.
- Copy one key, or a whole environment as `.env` lines. A copied key is cleared from the clipboard after 60 seconds, where the browser allows it.
- A "Needs attention" list for expired or expiring keys and for old keys waiting to be removed.

**Logins**

- Site, email, sign-in methods, 2FA type, where your recovery codes are, workspace and billing.
- Link a provider to the login that owns it.
- CSV import and export. Website passwords are never stored.

**Security and devices**

- Passkey sign-in (fingerprint, face or PIN). There is no login password.
- The app locks after 5 minutes away, or with **Lock now** in the gear menu.
- Installable on a phone home screen. Devices that open the same address share the same data.
- An edit made from an out-of-date screen is rejected instead of silently overwriting the newer one.

## What is encrypted and what is not

Credentials are encrypted **in your browser** before they are sent (AES-256-GCM, with a key made from your **vault password** by PBKDF2-SHA-256, 600,000 rounds).

| Data | Stored on the server as |
|------|-------------------------|
| Key values, labels, environments, `.env` names, "used in", notes, expiry dates | Encrypted |
| Provider details: linked login, organisation, dashboard link, notes | Encrypted |
| Provider names (for example "Stripe") | **Plain text** |
| Logins: site, URL, email, sign-in methods, 2FA type, recovery location, workspace, billing | **Plain text** |
| Vault password | Never sent, never stored |

Anyone who can read the database or a backup file can see your provider names and logins. They cannot read your keys without the vault password. Do not put secrets in the login fields.

Other protections:

- One owner only. The first passkey needs a setup secret. More devices need a 12-character code that lasts 10 minutes.
- Sessions are random tokens, stored hashed. Failed sign-in attempts are rate-limited (in memory per isolate on Cloudflare Workers; add a free Cloudflare WAF rate-limiting rule for public deployments).
- Pages are served with a strict Content-Security-Policy.

> **If you forget the vault password, your keys cannot be recovered. Nobody can reset it.** Write it down somewhere safe.

## Quick start

You need [Node.js](https://nodejs.org) 22.13 or newer. No account and no cloud are required.

```bash
npm install
npm start
```

On Windows you can double-click `start.cmd` instead of running `npm start`.

1. Open <http://localhost:8787>.
2. Enter the **setup secret** that the app prints (also saved in `data/setup-secret.txt`).
3. Create your passkey, then choose a vault password.

The database, setup secret and backups live in the `data` folder. In this mode the server listens on your computer only and refuses requests for any other host name.

## Put it online with Cloudflare

This gives you an HTTPS address that works from your phone. Do the steps in order.

> **Choose the final web address before you create your first passkey.** A passkey only works on the address it was made for.

If you already use the app locally, first start it and unlock once. Then click the gear and **Download encrypted backup**.

1. Log in and create a database:

   ```bash
   npx wrangler login
   npx wrangler d1 create authtracker
   ```

2. Copy `wrangler.example.toml` to `wrangler.toml` (gitignored), replace `database_id` with the value that was printed, and set your address:

   ```toml
   RP_ID = "authtracker.<your-subdomain>.workers.dev"
   RP_ORIGIN = "https://authtracker.<your-subdomain>.workers.dev"
   ```

3. Create the tables, deploy, then set a setup secret of 20 or more random characters:

   ```bash
   npx wrangler d1 migrations apply DB --remote
   npm run deploy
   npx wrangler secret put SETUP_SECRET
   ```

   Deploying before the secret exists is safe: every registration is refused until it is set.

4. Open your address, enter the setup secret and create your first passkey.
5. Choose a vault password. To bring local data across, choose **Restore from backup** instead and type that backup's vault password.

**Updating later:** first back up your database (`npm run backup:d1` or in-app **Download encrypted backup**), then run `npx wrangler d1 migrations apply DB --remote`, then `npm run deploy`.

## Use it on your phone

1. Open your `https://` address in the phone's browser.
2. Add it to the home screen:
   - **Android (Chrome):** menu, then **Install app** or **Add to Home screen**.
   - **iPhone (Safari):** Share button, then **Add to Home Screen**.
3. On a signed-in device, click the gear, then **Add a device**. A code like `XXXX-XXXX-XXXX` appears.
4. On the phone, tap **Add this device**, type the code, create a passkey and enter your vault password.

The same steps add any other device.

**Without Cloudflare:** phones need HTTPS and a real host name, so `http://192.168...` will not work. Put a certificate for your own host name in `data/tls/key.pem` and `data/tls/cert.pem`, then start with the environment variables `HOST=0.0.0.0` and `RP_ID=<your-host-name>`. Behind a reverse proxy, all visitors share one rate-limit counter.

## Connect AI tools (MCP)

An MCP server lets Claude Code look up your providers and write keys into a project's `.env` file, without ever receiving the secret values.

| Tool | What it does |
|------|--------------|
| `list_providers` | Lists providers, environments and expiry counts |
| `get_provider` | Shows one provider's credentials, with secrets cut to the last 4 characters |
| `find_login` | Finds which email and sign-in method you used |
| `expiring` | Lists expired and soon-to-expire keys |
| `write_env` | Writes one environment's keys into a `.env` file |

The AI **can** see names, labels, notes, logins and email addresses, and the full value of non-secret kinds (publishable key, client ID, access key ID, project ID).

### Set it up

1. In the app: gear, then **Connect AI tool**, then **Create code**. The code starts with `atk_`, defaults to 90-day expiry (configurable when creating it), and is shown once.
2. In the project folder, run `npm run mcp:setup`. Enter your app address (for local use `http://localhost:8787`, not `127.0.0.1`), the code and your vault password.
3. Answer whether to block AI tools from reading `.env` files (see below).
4. Run the `claude mcp add authtracker ...` line that setup prints.

The saved key is kept in your operating system's credential store (Windows Credential Manager, macOS Keychain, or Linux Secret Service). Anyone using your unlocked account could read it, so lock your computer when you leave it. The vault password itself is not stored.

### Safety rules for `write_env`

- The path must be absolute, and the file must be named `.env` or `.env.something` (`.env.example` and similar are refused).
- If git would commit the file or its backup, nothing is written. Add `.env*` to the project's `.gitignore`.
- Writing live or prod keys, or writing outside a git project, asks you to confirm.
- An existing file is backed up first.

### Blocking AI tools from reading `.env`

If you answer yes, setup adds these rules to `~/.claude/settings.json` and backs up the old file:

```text
Read(**/.env)
Read(**/.env.*)
Bash(cat *.env*)
Bash(type *.env*)
```

The AI then cannot read the keys it just wrote. It also cannot read `.env` files while debugging. These rules cover common reads, not every possible command. Delete the four lines to undo.

### Disconnect

```bash
npm run mcp:forget
claude mcp remove authtracker
```

Then, in the app, open **Connect AI tool** and click **Revoke** next to the code.

## Backups and recovery

- **From the app:** gear, then **Download encrypted backup** or **Restore backup**. Keys stay encrypted in the file, but provider names and logins are readable, so store it privately. A backup restores only into the same vault, or into a new app with no vault yet.
- **Local mode:** a database copy is always saved daily in `data/backups` (the newest 14 are kept). Set `BACKUP_DIR` to also mirror daily backups (with an install-scoped filename so shared folders never collide) and save manual backups on another drive or in a private synced folder. `npm run backup` makes one now.
- **Cloudflare D1 mode:** AuthTracker does not run the daily local backup job in Workers. Alongside Cloudflare D1 Time Travel, take an off-Cloudflare copy with `npm run backup:d1` or in-app **Download encrypted backup** before migrations and periodically.

**Lost your passkey, running locally:** run `npm run reset-owner`, start the app and set up again with the setup secret.

**Lost every device, running on Cloudflare:**

```bash
npx wrangler d1 execute DB --remote --file scripts/reset-owner.sql
npx wrangler secret put SETUP_SECRET
```

Then open the same address and do the first setup again. Your data stays; enter your vault password to unlock the keys. Running `reset-owner` also revokes active `atk_` AI access tokens.

## Development

Built with TypeScript, [Hono](https://hono.dev), Cloudflare Workers and D1 (SQLite), a framework-free web app built with Vite, [SimpleWebAuthn](https://simplewebauthn.dev) and the Model Context Protocol SDK. The same server code also runs on Node.

```text
src/web      browser app (PWA), where encryption happens
src/worker   API and authentication
src/server   local Node server
src/shared   code used by both sides
mcp/src      MCP server for AI tools
migrations   database schema
docs         interactive showcase (index.html), media, design specs and research
test         tests
```

| Command | What it does |
|---------|--------------|
| `npm test` | Run the tests |
| `npm run typecheck` | Check types |
| `npm run build` | Build the web app |
| `npm start` | Build and run locally on Node |
| `npm run dev` | Run with wrangler (Cloudflare emulation) |
| `npm run deploy` | Build and deploy to Cloudflare |
| `npm run backup` | Save a manual backup of the local SQLite database |
| `npm run backup:d1` | Export a remote Cloudflare D1 SQL backup locally |

To use `npm run dev`:

1. Copy `.dev.vars.example` to `.dev.vars` (overrides the production address with `localhost`) and `wrangler.example.toml` to `wrangler.toml` (both gitignored).
2. Run `npx wrangler d1 migrations apply DB --local`.
3. Run `npm run build`, then `npm run dev`.

Design documents are in [`docs/superpowers/specs`](docs/superpowers/specs), and the research behind the credential types is in [`docs/research`](docs/research).

## Security

See [`SECURITY.md`](SECURITY.md) for reporting vulnerabilities privately.

## License

AuthTracker source code is licensed under the [MIT License](LICENSE). Third-party showcase assets in `docs/site/vendor/` (GSAP 3.15.1, under the GSAP Standard "No Charge" License — see [`docs/site/vendor/README.txt`](docs/site/vendor/README.txt)) and `docs/site/fonts/` (Red Hat fonts, under [SIL OFL 1.1](docs/site/fonts/LICENSE)) are excluded from the root MIT License.
