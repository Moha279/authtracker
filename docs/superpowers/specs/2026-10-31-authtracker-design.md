# AuthTracker — Design

Date: 2026-10-31
Status: draft, waiting for owner approval

## Why

AuthTracker is a personal web app for one person (the owner). It fixes two everyday problems:

1. **API keys take too long to find.** When a tool needs an API key, the owner goes back to the provider's website, logs in, finds the key, copies it, and pastes it into the tool. AuthTracker keeps the keys in one place so getting one is: open the app, find it, copy it.
2. **Forgotten logins.** Coming back to a website, the owner doesn't remember whether they have an account there, which email they used, or how they signed in (Google, GitHub, email and password, passkey…). AuthTracker answers that with a quick search.

## Goals

- Works on phone and desktop from the same website, and can be installed on the phone's home screen like an app.
- **Same data everywhere:** anything added on the laptop shows up on the phone, and the other way around.
- Two separate tabs: **API Keys** and **Auth Tracker**.
- Fast and simple. Adding or copying something takes a few taps.
- API keys are encrypted and private to the owner.

## Non-goals

- No passwords are stored, ever (neither website passwords nor the owner's own).
- Not for other users. No sign-up, sharing, or teams.
- No browser extension and no autofill into other websites.
- No native Android or iOS app. The installable website replaces it.

## Anti-goals (failure even if it "works")

- Anyone other than the owner can read an API key, including from a leaked database or the hosting company.
- API keys are stored with some other company's app or service (the owner said "it should not be saved in another").
- Using it feels slow: unlocking with a long password every time, or retyping a provider name for every key.

## Tab 1: API Keys

Each saved key has exactly three things (the owner asked for nothing more):

| Field | Example | Notes |
|---|---|---|
| Provider | OpenAI | Free text the first time; after that, providers already used appear as tap-buttons. |
| Type | Secret / Public | One of the two. |
| Key | `sk-…` | Encrypted. **Copy only, never shown on screen.** |

Behaviour:
- List grouped or sorted by provider, with search by provider name.
- One tap copies the key to the clipboard, with a short "Copied" confirmation.
- Add, edit (provider/type, or replace the key), and delete. Delete asks for confirmation.
- Because the key is never shown, an entry is identified by provider + type. More than one key for the same provider + type is allowed; the list shows the date each was added so they can be told apart. *(Builder's call how exactly to label duplicates, but it must stay one tap to copy.)*

## Tab 2: Auth Tracker

From the owner's AuthTracker presentation, confirmed in conversation.

Each entry:
- **Website name** and **link**. Pasting a link fills in the name automatically (from the domain, e.g. `https://www.netflix.com/login` → "Netflix"); the owner can change it.
- **Email used**, picked with one tap from emails already used in other entries, or typed new.
- **Sign-in method:** Google, GitHub, Apple, Microsoft, email + password, passkey, other. One per entry.

Screen:
- Search at the top, live as you type ("Do I have an account at X?").
- A–Z bar to jump to a letter.
- Small statistics at the top: total accounts, % using Google sign-in, number using passkeys.
- Tap an entry: copy the email in one tap, or open the website.
- Add, edit, delete (delete asks for confirmation).
- **Export to CSV** and **import from CSV** (all Auth Tracker entries). The owner has no existing data, so the app starts empty and the builder designs the CSV columns. What matters is that an export can be imported back without losing anything. On import, a row with the same website and email as an existing entry updates that entry and doesn't create a duplicate.

No passwords anywhere in this tab.

## How it gets made

### Owner's decisions
- A website usable on phone and desktop, installable to the phone home screen.
- Data syncs between devices.
- API keys are encrypted and stored only in the owner's own place, not with another app.
- Unlocking must be easy (see Security).

### My calls (the owner can change these)
- **Hosting and database:** Cloudflare, on the owner's own Cloudflare account (already connected). One Cloudflare Worker serves the site and a small API. The data lives in Cloudflare D1, a small database. The free tier is enough.
- **Installable app:** a Progressive Web App (manifest + service worker) so it can be added to the home screen and opens full-screen. Offline use is not required. If the app is offline it may show the last loaded list read-only, but that's optional.
- **Frontend:** a simple, mobile-first single-page app. The framework is left to the builder; keep it small and easy for a beginner to read.
- **Design:** clean and mobile-first, light and dark mode, large tap targets. Visual style is left to the builder.

## Security

The owner wants it "easy, but encrypted and secure from other people."

1. **Only the owner can sign in.** The app uses passkeys: fingerprint, face, or the device PIN. The first passkey registered becomes the owner's; after that, new registrations are locked. Adding a passkey for a new device requires being signed in on an existing device (for example, a one-time code or QR shown there). No email and password login.
2. **API keys are end-to-end encrypted.** Keys are encrypted in the browser before they are sent, so the server and database only ever hold scrambled text. The encryption key is never sent to the server.
3. **Unlocking stays easy.** My call on the approach:
   - The first time on each device, the owner enters a **vault password** once. The browser turns it into an encryption key and keeps it on that device as a non-exportable key.
   - After that, opening the app needs only the passkey (fingerprint, face, or PIN). No password again on that device.
   - If the browser supports the WebAuthn PRF extension, the builder may use it to unlock the vault from the passkey itself, with the vault password as the fallback for unsupported devices. Optional.
   - **Important consequence:** if the vault password is forgotten and no device still has it unlocked, the saved API keys **cannot be recovered**. The app must say so clearly when the password is first set.
4. **Auth Tracker data** (website, email, sign-in method) is protected by the sign-in but not end-to-end encrypted. My call: it's less sensitive, and this keeps the import, export, and search simple.
5. **What opening the app takes** (my call): on a device that is already set up, the app asks for the passkey (fingerprint, face, or PIN) each time it is opened after more than 5 minutes away. The server session lasts about 30 days per device; when it expires, the owner signs in again with the passkey. The vault key stays on the device, so the vault password is **not** asked again. Only "Sign out" on a device clears its vault key. PRF stays optional: the fingerprint lock is an app lock, which is accepted for a personal app.
6. **First setup is guarded** (my call): the deploy sets a one-time setup secret (an environment variable). Registering the first passkey requires it, so a stranger who finds the URL first can't become the owner.
7. **Recovery if every device is lost** (my call): no email recovery. The owner controls the Cloudflare account, so a documented command (e.g. a `wrangler` command run by hand) resets the passkeys and re-enables setup with a new setup secret. The Auth Tracker data survives. API keys survive too and come back once the vault password is entered.
8. **Hosting trust** (my call, owner already agreed that keys live in their own Cloudflare account): Cloudflare serves the page code that does the encrypting, so in theory the hosting company could change that code. This leftover risk is accepted for a personal app.
9. **Domain** (my call): the app lives on its `*.workers.dev` address. Passkeys are tied to the domain, so if the owner wants a custom domain, it must be set **before** the first passkey is registered.
10. Copying a key: optionally clear the clipboard after about a minute where the browser allows it. This is a nice-to-have.

## Left to the builder

- Frontend framework, styling approach, and component structure.
- Database schema details.
- Exact session handling and the flow for adding a new device, within the rules above.
- Exact list of sign-in methods beyond the ones named.
- How the name is guessed from a pasted link.
- Tests: core logic (encryption round-trip, name-from-URL, CSV import/export, single-owner lock) must be tested.

## Success looks like

- On the laptop, the owner adds "OpenAI / Secret / sk-…". A moment later, on the phone, they unlock with a fingerprint, tap OpenAI, and the key is on the clipboard.
- Typing "netf" in the Auth Tracker shows "Netflix · me@gmail.com · Google" right away.
- Someone who gets hold of the database sees no readable API keys.
