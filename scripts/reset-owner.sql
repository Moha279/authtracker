-- Recovery: forget the owner's devices and revoke AI access tokens so a new first passkey can be set up.
-- Leaves vault, api_keys and accounts untouched.
DELETE FROM credentials;
DELETE FROM sessions;
DELETE FROM device_codes;
DELETE FROM challenges;
UPDATE access_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL;
