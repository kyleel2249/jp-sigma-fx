-- Retire sealed holdout fingerprints from active experiment qualification.
-- Existing rows are copied unchanged for audit/history; new experiment rows may have NULL fingerprints.
DROP INDEX IF EXISTS strategy_experiment_versions_lineage;
DROP INDEX IF EXISTS strategy_experiment_versions_holdout;
ALTER TABLE strategy_experiment_versions RENAME TO strategy_experiment_versions_legacy;
CREATE TABLE strategy_experiment_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL,
  session TEXT NOT NULL CHECK(session IN ('NEW_YORK','LONDON','ASIA')),
  strategy_id TEXT NOT NULL,
  strategy_version TEXT NOT NULL,
  parent_version TEXT NOT NULL,
  holdout_fingerprint TEXT,
  stage TEXT NOT NULL CHECK(stage IN ('proposed','training','validation','reject','quarantine')),
  reason TEXT,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(uid,session,strategy_id,strategy_version,holdout_fingerprint)
);
INSERT INTO strategy_experiment_versions
  (id,uid,session,strategy_id,strategy_version,parent_version,holdout_fingerprint,stage,reason,payload,created_at)
SELECT id,uid,session,strategy_id,strategy_version,parent_version,holdout_fingerprint,stage,reason,payload,created_at
FROM strategy_experiment_versions_legacy;
DROP TABLE strategy_experiment_versions_legacy;
CREATE INDEX strategy_experiment_versions_lineage ON strategy_experiment_versions(uid,session,strategy_id,created_at DESC);
CREATE INDEX strategy_experiment_versions_version ON strategy_experiment_versions(uid,session,strategy_id,strategy_version);
