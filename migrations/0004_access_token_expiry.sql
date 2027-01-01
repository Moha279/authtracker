-- Optional expiry timestamp (ISO-8601 UTC) for read-only AI access tokens.
-- NULL means the token does not expire (keeps existing tokens working on upgrade).
ALTER TABLE access_tokens ADD COLUMN expires_at TEXT;
