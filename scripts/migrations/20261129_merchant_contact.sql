BEGIN;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS phone VARCHAR(16);
UPDATE merchants m SET email = u.email FROM users u WHERE m."userId" = u.id AND (m.email IS NULL OR btrim(m.email) = '');
COMMIT;