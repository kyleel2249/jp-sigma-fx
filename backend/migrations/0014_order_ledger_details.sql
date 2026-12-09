-- Preserve the full execution intent and exchange response for auditable lot-level trading.
ALTER TABLE order_ledger ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE order_ledger ADD COLUMN result_json TEXT NOT NULL DEFAULT '{}';
