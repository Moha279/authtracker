-- v2: one provider has many credentials. Only the provider name is plaintext;
-- meta and data are encrypted in the browser (v1. ciphertext, up to 32768 chars).
CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  meta TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Named credentials_v2 because the table credentials already holds the passkeys.
CREATE TABLE credentials_v2 (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (provider_id) REFERENCES providers (id)
);
CREATE INDEX credentials_v2_provider ON credentials_v2 (provider_id);
-- Read-only access tokens: only a hash is stored.
CREATE TABLE access_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
-- New optional account details (filled in by the app later).
ALTER TABLE accounts ADD COLUMN methods TEXT;
ALTER TABLE accounts ADD COLUMN tfa TEXT;
ALTER TABLE accounts ADD COLUMN recovery_location TEXT;
ALTER TABLE accounts ADD COLUMN workspace TEXT;
ALTER TABLE accounts ADD COLUMN billing TEXT;
