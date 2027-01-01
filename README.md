# AuthTracker

**A private, single-user local vault for developer API keys, and a record of how you sign in to every account.** Download the ZIP, clone, or fork it and run it on your own computer — no cloud account required.

![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-4-e36002?style=flat-square&logo=hono&logoColor=white)
![Node.js & SQLite](https://img.shields.io/badge/Node.js_22%2B-SQLite-339933?style=flat-square&logo=node.js&logoColor=white)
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
- [Updating](#updating)
- [Use it on your phone (optional local HTTPS)](#use-it-on-your-phone-optional-local-https)
- [Connect AI tools (MCP)](#connect-ai-tools-mcp)
- [Backups and recovery](#backups-and-recovery)
- [Moving from an earlier Cloudflare deployment](#moving-from-an-earlier-cloudflare-deployment)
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

Keys and provider metadata are encrypted inside your browser (or locally inside the MCP server when writing `.env` files). The local server stores ciphertext in SQLite and never receives your vault password.

```mermaid
flowchart LR
  subgraph Device["Your Device (Browser / PWA)"]
    UI["Keys & Logins UI"]
    Crypto["WebCrypto\nPBKDF2-SHA-256 (600k)\n+ AES-256-GCM"]
    IDB["IndexedDB\n(non-extractable key)"]
    UI --> Crypto
    Crypto --> IDB
  end

  subgraph Server["Local Server (Node.js + SQLite)"]
    API["Hono API\nPasskeys (WebAuthn)\n+ Hashed Sessions"]
    DB["SQLite (node:sqlite)\n(ciphertext + plaintext logins\n& provider names)"]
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
  MCP <-->|"atk_ token (localhost / local HTTPS)\ndecrypts locally"| API
```

## Features

**API keys**

- One provider holds many credentials: secret, publishable, webhook, client ID, token, connection string, private key and more.
- Each credential has an environment (live, test, prod, staging, dev), a `.env` name, notes, "used in" and an expiry date.
- Templates for Stripe, OpenAI, Anthropic, AWS, GitHub, Google OAuth, Supabase, Cloudflare and Clerk, plus custom providers.
- Copy one key, or a whole environment as `.env` lines. AuthTracker tries to clear copied secrets from the clipboard after 60 seconds where the browser allows it.
- A "Needs attention" list for expired or expiring keys and for old keys waiting to be removed.

**Logins**

- Site, email, sign-in methods, 2FA type, where your recovery codes are, workspace and billing.
- Link a provider to the login that owns it.
- CSV import and export. Website passwords are never stored.

**Security and devices**

- Passkey sign-in (fingerprint, face or PIN). There is no login password.
- The app locks after 5 minutes away, or with **Lock now** in the gear menu.
- Installable as a PWA. Devices that open the same HTTPS address share the same local database.
- An edit made from an out-of-date screen is rejected instead of silently overwriting the newer one.

## What is encrypted and what is not

Credentials are encrypted **in your browser** before they are sent (AES-256-GCM, with a key made from your **vault password** by PBKDF2-SHA-256, 600,000 rounds).

| Data | Stored in SQLite as |
|------|---------------------|
| Key values, labels, environments, `.env` names, "used in", notes, expiry dates | Encrypted |
| Provider details: linked login, organisation, dashboard link, notes | Encrypted |
| Provider names (for example "Stripe") | **Plain text** |
| Logins: site, URL, email, sign-in methods, 2FA type, recovery location, workspace, billing | **Plain text** |
| Vault password | Never sent, never stored |

Anyone who can read the database or a backup file can see your provider names and logins. They cannot read your keys without the vault password. Do not put secrets in the login fields.

Other protections:

- One owner only. The first passkey needs a setup secret. More devices need a 12-character code that lasts 10 minutes.
- Sessions are random tokens, stored hashed. Failed sign-in attempts are rate-limited in memory per client socket address (`x-authtracker-client`, stripped and rewritten by `src/server/runtime.ts`).
- Pages are served with a strict Content-Security-Policy.

> **If you forget the vault password, your keys cannot be recovered. Nobody can reset it.** Write it down somewhere safe.

## Quick start

You need [Node.js](https://nodejs.org) **22.13 or newer**. No account and no cloud hosting are required.

1. **Get the code** — choose whichever you prefer:
   - **Download ZIP:** click **Code → Download ZIP** on GitHub and extract it.
   - **Clone or fork:** `git clone https://github.com/<you-or-upstream>/authtracker.git`
2. **Start AuthTracker:**
   - **Windows:** double-click `start.cmd`.
   - **macOS / Linux:** run `./start.sh` in the AuthTracker folder.
   - **Or manually:** `npm install` then `npm start`.

   `start.cmd` and `start.sh` verify your Node.js version, automatically install packages (with `--include=dev`) on first run or after dependency updates, and start the server.

3. Open <http://localhost:8787>.
4. Enter the **setup secret** printed in the terminal (also saved in `setup-secret.txt` inside your data folder).
5. Create your passkey, then choose a vault password.

By default, the server listens on `127.0.0.1` only and refuses requests for any other host name.

### Where your data lives

| Situation | Data folder |
|-----------|-------------|
| `DATA_DIR` env var is set | That path |
| Older install with `./data/authtracker.db` inside the repo folder | `./data` (kept automatically) |
| New install on Windows | `%LOCALAPPDATA%\AuthTracker` |
| New install on macOS | `~/Library/Application Support/AuthTracker` |
| New install on Linux | `$XDG_DATA_HOME/authtracker` (defaults to `~/.local/share/authtracker`) |

The startup banner prints the exact data folder, backup folder, and `New empty vault created at: ...` when initializing a fresh database.

## Updating

- **If you cloned or forked:** run `git pull`, then launch with `start.cmd`, `./start.sh`, or `npm start`. Dependencies are reinstalled automatically when `package-lock.json` changes.
- **If you downloaded a ZIP:** extract the new ZIP and start it. Because new installs store data in your per-user app data folder (outside the repo), your vault stays intact.
  - **Older ZIP installs storing `./data` inside the old folder:** copy that `data` folder into your new AuthTracker folder before starting — or move it into your per-user data folder above — and only delete the old folder after verifying your keys unlock.

## Use it on your phone (optional local HTTPS)

AuthTracker runs completely locally, so phone access works over your home Wi-Fi or a private VPN (such as Tailscale) with HTTPS.

> **Choose the final hostname before you create your first passkey.** A passkey is bound to the exact hostname it was created on, and `RP_ID` must be a hostname (for example `my-pc.lan` or `my-pc.tailnet.ts.net`), **not** an IP address.

1. Generate a TLS certificate for your chosen hostname (for example with [mkcert](https://github.com/FiloSottile/mkcert) or your VPN's certificate tool).
2. Install/trust that certificate authority (CA) on your phone.
3. Put `key.pem` and `cert.pem` inside `<data-folder>/tls/`.
4. Start AuthTracker bound to your network interface and hostname:

   **macOS / Linux:**

   ```bash
   HOST=0.0.0.0 RP_ID=my-pc.lan ./start.sh
   ```

   **Windows (PowerShell):**

   ```powershell
   $env:HOST="0.0.0.0"
   $env:RP_ID="my-pc.lan"
   npm start
   ```

   *(Optional: set `RP_ORIGIN=https://my-pc.lan` if accessing through a reverse proxy on a different public port than `PORT`.)*

5. Open `https://my-pc.lan:8787` on your phone and add it to the home screen.

**Already set up on `localhost` and switching to a LAN/VPN hostname?**

1. While still running on `localhost`, open the gear menu and click **Add a device** to generate a 10-minute device code.
2. Restart AuthTracker with the new `HOST` and `RP_ID` within 10 minutes. (Note: `localhost:8787` stops answering once `RP_ID` changes.)
3. Open the new `https://` address, tap **Add this device**, type the code, and create a passkey for the new hostname. Your existing vault password unlocks all your saved keys.
4. If you already restarted without a device code, run `npm run reset-owner` to register a fresh passkey (your vault stays untouched).

Behind a reverse proxy, all visitors share one socket rate-limit counter.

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
2. In the AuthTracker folder, run `npm run mcp:setup`. Press Enter for the default address (`http://localhost:8787`), or enter your local `https://` address if using local TLS, then paste the access code and vault password.
   - If using a private CA (such as mkcert), set `NODE_EXTRA_CA_CERTS` to your CA root certificate file before running `npm run mcp:setup`; setup will automatically include it in the printed `claude mcp add` command.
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
- **Automatic daily copies:** a SQLite database copy is always saved daily in `<data-folder>/backups` (the newest 14 are kept).
- **Extra off-disk mirror:** set `BACKUP_DIR` to also mirror daily backups (with an install-scoped filename so shared folders never collide) and save manual backups on another drive or in a private synced folder. `npm run backup` makes one now.
- **Lost your passkey:** run `npm run reset-owner`, start the app, and set up again with the setup secret printed on startup (also in `setup-secret.txt`). Your saved data stays intact, and active `atk_` AI access tokens are revoked.

## Moving from an earlier Cloudflare deployment

Cloudflare Workers / D1 deployment has been removed (the last Cloudflare-capable commit is `deb22ff`; see [`docs/adr/0001-local-only-node-sqlite.md`](docs/adr/0001-local-only-node-sqlite.md)). To move an existing cloud vault to local-only AuthTracker:

1. Open your deployed cloud app, click the gear menu, and choose **Download encrypted backup** (JSON). Note that SQL dumps from the removed `backup:d1` script cannot be imported locally.
2. Start local AuthTracker against a fresh empty data directory (use `DATA_DIR` if you already have a separate local vault, to avoid `409 different-vault`).
3. Choose **Restore from backup**, select the downloaded JSON file, and enter your vault password.
4. Unlock and confirm your provider, key, and login counts match.
5. Create a new passkey and a new `atk_` access code, then re-run `npm run mcp:setup` so your MCP config points to your local URL.
6. Only after confirming everything locally, delete your old Cloudflare Worker and D1 database.

## Development

Built with TypeScript, [Hono](https://hono.dev), Node.js (`node:sqlite`), a framework-free web app built with Vite, [SimpleWebAuthn](https://simplewebauthn.dev), and the Model Context Protocol SDK.

```text
src/web      browser app (PWA), where encryption happens
src/api      Hono REST API, sessions, passkeys, and validation
src/server   local Node server, SQLite wrapper, backups, and owner reset
src/shared   code used by browser, server, and MCP
mcp/src      MCP server for AI tools
migrations   ordered SQLite schema migrations
docs         interactive showcase (index.html), ADRs, media, design specs, and research
test         Vitest test suites (pure Node)
```

| Command | What it does |
|---------|--------------|
| `npm start` | Build and run locally (`http://localhost:8787`) |
| `npm test` | Run all tests (pure Node + in-memory SQLite) |
| `npm run typecheck` | Check TypeScript types |
| `npm run build` | Build the web app into `dist/` |
| `npm run backup` | Save a manual backup of your local SQLite database |
| `npm run reset-owner` | Clear passkeys/sessions and revoke AI tokens locally |
| `npm run mcp:setup` | Connect Claude Code's MCP server to AuthTracker |
| `npm run mcp:forget` | Remove saved MCP config from OS keyring |

Design documents are in [`docs/superpowers/specs`](docs/superpowers/specs), architecture decisions are in [`docs/adr`](docs/adr), and the research behind credential types is in [`docs/research`](docs/research).

## Security

See [`SECURITY.md`](SECURITY.md) for reporting vulnerabilities privately.

## License

AuthTracker source code is licensed under the [MIT License](LICENSE). Third-party showcase assets in `docs/site/vendor/` (GSAP 3.15.1, under the GSAP Standard "No Charge" License — see [`docs/site/vendor/README.txt`](docs/site/vendor/README.txt)) and `docs/site/fonts/` (Red Hat fonts, under [SIL OFL 1.1](docs/site/fonts/LICENSE)) are excluded from the root MIT License.
