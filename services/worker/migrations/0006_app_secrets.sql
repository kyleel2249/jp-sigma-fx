-- Owner-managed API keys and settings entered from the mobile app.
-- Secrets are AES-256-GCM encrypted (key = Worker secret SECRETS_ENCRYPTION_KEY); settings are non-sensitive plaintext.
CREATE TABLE IF NOT EXISTS app_secrets (
  name TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('secret','setting')),
  value TEXT,
  ciphertext TEXT,
  iv TEXT,
  hint TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by TEXT NOT NULL,
  CHECK ((kind='setting' AND value IS NOT NULL AND ciphertext IS NULL) OR (kind='secret' AND value IS NULL AND ciphertext IS NOT NULL AND iv IS NOT NULL))
);
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0006_app_secrets');
