-- "Reset Demo history" hides records up to cleared_at. Nothing is deleted, so the history can be restored.
CREATE TABLE IF NOT EXISTS demo_history_marks (
  uid TEXT PRIMARY KEY,
  cleared_at INTEGER NOT NULL
);
