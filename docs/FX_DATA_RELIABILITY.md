# Bitget market-data reliability

## Provider
There is exactly one market-data provider: Bitget USDT-FUTURES. The only eligible instrument is GBPUSDUSDT. There is no provider ranking, fallback chain, spot/CFD substitution or stale last-good fallback.

## Endpoints
| Workload | Source |
|---|---|
| Recent candles | Bitget v2 mix market candles |
| Older candles | Bitget v2 mix market history-candles |
| Tickers | Bitget v2 mix market tickers |
| Order book | Bitget v2 mix market merge-depth |
| Tape | Bitget v2 mix market fills |
| Live strategy and forward testing | Bitget GBPUSDUSDT observations |
| Backtesting and walk-forward | Persisted Bitget GBPUSDUSDT OHLCV |

## Failure policy
- Validate every returned candle and exclude forming bars.
- Reject stale, incomplete, duplicated, unordered or malformed data.
- On Bitget outage, rate limit, authentication failure or invalid payload, report DATA UNAVAILABLE and abstain.
- Never substitute Twelve Data, Alpha Vantage, spot FX, Bitget CFD or another price basis.
- Missing data is not a strategy rejection or no-opportunity result.

GET /api/market/feeds reports the Bitget-only policy. GET /api/market/data-health reports persisted candle coverage. The legacy third-party backfill endpoint returns HTTP 410.
