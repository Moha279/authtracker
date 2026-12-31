-- Which device code a registration ceremony is using (NULL for the first
-- passkey, which uses SETUP_SECRET instead). The code is only used up once
-- the passkey is verified.
ALTER TABLE challenges ADD COLUMN device_code TEXT;
