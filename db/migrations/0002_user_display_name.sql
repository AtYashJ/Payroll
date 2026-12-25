-- Head managers are not employees, so they have no full_name. Every account needs a
-- display name (shown in the app and returned by GET /auth/me).
BEGIN;
ALTER TABLE user_account ADD COLUMN display_name text;
UPDATE user_account SET display_name = login_id WHERE display_name IS NULL;
ALTER TABLE user_account ALTER COLUMN display_name SET NOT NULL;
COMMIT;
