# ADR-0001: Local-only Node.js and SQLite runtime

- **Status:** Accepted
- **Date:** 2027-01-01

## Context

AuthTracker previously supported two runtimes: Cloudflare Workers + D1 for cloud hosting and Node.js (`node:sqlite`) for local use. Maintaining Wrangler configs, D1 bindings, Worker test harnesses, and cloud deployment guides added complexity and encouraged putting a single-user key vault online, whereas the owner wants anyone to simply download, clone, or fork AuthTracker and run it locally on their own computer.

## Decision

1. **Remove Cloudflare Workers, D1, and Wrangler deployment completely.** Delete `wrangler.example.toml`, `wrangler.test.toml`, `.dev.vars.example`, `scripts/backup-d1.ts`, `scripts/reset-owner.sql`, and Cloudflare devDependencies/scripts. Keep **Cloudflare** solely as a provider template so users can store their own Cloudflare API tokens in the vault.
2. **Rename runtime-neutral modules to reflect reality:** `src/server/d1.ts` -> `src/server/db.ts` (minimal local `Database`/`PreparedStatement`/`AssetFetcher` types), `src/worker/` -> `src/api/`, and `test/worker/` -> `test/api/` running directly on in-memory `node:sqlite` in Vitest.
3. **Read client IP exclusively from the local socket.** `src/server/runtime.ts` strips any incoming `x-authtracker-client` header and sets it from `socket.remoteAddress`; `src/api/clientKey.ts` ignores `CF-Connecting-IP`.
4. **Persist vault data outside the code folder for new installs.** `resolveDataDir()` honors explicit `DATA_DIR` first, preserves existing `<repoRoot>/data/authtracker.db` for backward compatibility, and otherwise defaults to a per-user OS data directory (`%LOCALAPPDATA%\AuthTracker`, `~/Library/Application Support/AuthTracker`, `~/.local/share/authtracker`) so updating via a fresh ZIP extract never hides or risks deleting the vault.
5. **Keep optional local LAN/VPN HTTPS (`data/tls/`)** for phone access, with explicit warnings about passkey host binding and `NODE_EXTRA_CA_CERTS` support in `mcp:setup` for private CAs (such as mkcert).
6. **Hardened launchers.** `start.cmd` (CRLF) and `start.sh` (LF, executable) validate Node.js >= 22.13, install dependencies with `--include=dev` using a lockfile SHA-256 stamp, and start the app.

## Consequences

- **Simpler:** Zero cloud account, zero Wrangler setup, faster pure-Node test suite, and a single runtime to audit.
- **Trade-off (phones):** Mobile access requires running over HTTPS on your own LAN/VPN hostname with certificates trusted by the phone rather than a managed cloud URL.
- **Exit path for earlier Cloudflare deployments:**
  1. In the deployed cloud app, click the gear menu and **Download encrypted backup** (JSON). Note that SQL exports from the removed `backup:d1` script are not imported by the local app.
  2. Start the new local AuthTracker against a fresh empty data directory (`DATA_DIR` or default OS data folder) and choose **Restore from backup**.
  3. Unlock with your vault password and verify provider, key, and login counts match.
  4. Create a new passkey and a new `atk_` AI access code, then re-run `npm run mcp:setup`.
  5. Delete the old Cloudflare Worker and D1 database once verified.
  6. Note: git history before this change retains the last Cloudflare-capable commit (`deb22ff`).
