-- Per-trade journal: notes, lessons, rating and tags attached to a closed demo trade (its closing order).
CREATE TABLE IF NOT EXISTS trade_journal (
  uid TEXT NOT NULL REFERENCES app_users(uid),
  order_id TEXT NOT NULL REFERENCES orders(id),
  notes TEXT NOT NULL DEFAULT '',
  lessons TEXT NOT NULL DEFAULT '',
  rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  tags TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (uid, order_id)
);
INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0007_trade_journal');
