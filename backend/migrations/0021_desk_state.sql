-- Backup of the trading desk's own paper-trading state (one row per owner), replacing the former Firestore document.
CREATE TABLE IF NOT EXISTS desk_state (
  uid TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);
