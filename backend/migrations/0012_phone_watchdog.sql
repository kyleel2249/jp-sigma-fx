-- Last sign of life from each phone that runs auto-trading, so the scheduler can report silence once.
CREATE TABLE IF NOT EXISTS phone_heartbeats (
  uid TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL,
  running INTEGER NOT NULL,
  mode TEXT NOT NULL,
  live_positions INTEGER NOT NULL,
  alerted_at INTEGER
);
