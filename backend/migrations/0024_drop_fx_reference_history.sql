-- The FRED daily noon-rate history table is retired: all analysis, backtesting and forward testing read Bitget
-- GBPUSDUSDT USDT-FUTURES candles only (see docs/MARKET_DATA_PROVIDERS.md). Migration 0023 emptied it and nothing
-- reads or writes it any more. fx_analysis_snapshot stays: it caches the data-health completeness report.
DROP TABLE IF EXISTS fx_daily;
