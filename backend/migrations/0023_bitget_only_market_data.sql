-- Purge non-Bitget candle data and stale daily reference-price research.
DELETE FROM fx_candle_cache WHERE provider <> 'bitget_usdt_futures';
DELETE FROM fx_candle_observations WHERE provider <> 'bitget_usdt_futures';
DELETE FROM fx_provider_holds;
DELETE FROM market_data_provider_stats WHERE provider <> 'bitget_usdt_futures';
DELETE FROM fx_pair_provider_stats WHERE provider <> 'bitget_usdt_futures';
DELETE FROM fx_history_backfill_state WHERE provider <> 'bitget_usdt_futures';
DELETE FROM market_data_schedule WHERE task LIKE 'fx_backfill_%';
DELETE FROM fx_daily;
DELETE FROM fx_analysis_snapshot;
