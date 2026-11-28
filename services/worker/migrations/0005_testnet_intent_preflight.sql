-- Store the immutable market/risk snapshot used to prepare each testnet intent.
ALTER TABLE testnet_execution_intents ADD COLUMN reference_price TEXT;
ALTER TABLE testnet_execution_intents ADD COLUMN risk_json TEXT;
ALTER TABLE testnet_execution_intents ADD COLUMN preflight_expires_at TEXT;

CREATE INDEX IF NOT EXISTS testnet_intents_state_idx
  ON testnet_execution_intents(uid,state,updated_at DESC);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0005_testnet_intent_preflight');
