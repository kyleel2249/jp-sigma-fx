-- Execution journal columns for the Gold signal -> controlled live order path.
ALTER TABLE strategy_signals ADD COLUMN execution_status TEXT NOT NULL DEFAULT 'signal_only';
ALTER TABLE strategy_signals ADD COLUMN execution_error TEXT;
ALTER TABLE strategy_signals ADD COLUMN exchange_order_id TEXT;
ALTER TABLE strategy_signals ADD COLUMN client_order_id TEXT;
