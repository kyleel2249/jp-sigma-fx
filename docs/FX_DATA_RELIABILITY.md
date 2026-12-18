> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# FX data reliability

Used by `/api/market/fx`, the FX retest crosses, spot FX Demo orders and Demo position pricing.
Code: `backend/functions/_lib/fx-feed.js`.

## Providers, in order
| Name | Needs | Notes |
|---|---|---|
| `twelve_data` | `TWELVE_DATA_API_KEY` | Primary |
| `alpha_vantage` | `ALPHAVANTAGE_API_KEY` | Intraday FX needs a paid plan; a refusal holds it for 6 hours |
| `bitget_cfd` | `BITGET_API_KEY`, `BITGET_SECRET_KEY`, `BITGET_API_PASSPHRASE` | Forex CFD candles, at most 500 bars (5m: 100) |

## Rules
- Only closed candles that pass validation are returned. Age is counted in market-open time (Sunday 17:00 to Friday 17:00
  New York). Christmas Day and New Year's Day (17:00 New York the evening before to 17:00 New York that day) are closures
  too, on the server and in the app's entry rules. Other public holidays are not modelled and show as stale.
- Adaptive order: each spot provider's success rate and response time are tracked (weighted towards recent requests). After
  5 or more results, a spot provider succeeding less than half the time is tried after a healthier one until it recovers.
  Quota and key problems are excluded (they hold the provider anyway). Bitget CFD never moves ahead of a spot source.
  `FX_ADAPTIVE_PROVIDER_ORDER=false` keeps the configured order.
- A new Demo order or exit needs an open market and a newest bar that closed within one bar plus one minute.
- One upstream request per pair and timeframe per bar, shared between instances through D1 (migration `0015`).
- Rate limit: provider held 1 minute. Daily quota: until 00:00 UTC. Rejected key: 10 minutes. Other errors: that pair backs
  off from 30 seconds up to 10 minutes. A dropped connection or HTTP 502/503/504 is retried once.
- When every provider fails, the last series is served only if it still passes validation (`servedFromLastGood`).
- Keys are removed from provider messages before they are logged or returned.

## Settings
| Variable | Default | Meaning |
|---|---|---|
| `FX_TWELVE_DATA_RPM` | 8 | Per instance; set to your plan (GitHub repository variable works), `0` = no limit |
| `FX_ALPHAVANTAGE_RPM` | 5 | Per instance |
| `FX_BITGET_CFD_RPM` | 60 | Per instance |
| `FX_PROVIDER_ORDER` | all, as above | Comma-separated names; set in Cloudflare Pages |

## Checking
`GET /api/market/feeds` shows market state (with the current closure and whether it is a weekend or holiday), each
provider's measured health, the order providers will be tried in, configured and held providers, cooling feeds and last good answers without
calling any provider.

## Pair coverage

`/api/market/fx` and `/api/market/candle-history` accept any pair of two different ISO currencies in any spelling
(`EURCHF`, `EUR/CHF`, `EURCHF.s`, `GBPUSDUSDT`) and answer under the six-letter code, so every selected pair has a
Twelve Data feed and the same pair never costs two requests. Anything else is refused with HTTP 400 before a provider is
called. A pair Twelve Data does not list, or does not include in the plan, is held for six hours for that pair only
(`unsupported_symbol`): the next provider is tried, and the provider's health score and ranking are unaffected. Daily market
context follows the same rule; see [market data providers](MARKET_DATA_PROVIDERS.md).
