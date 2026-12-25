-- Existing keys get a protected copy after successful authentication.
ALTER TABLE letter_keys ADD COLUMN key_secret BLOB;
