> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Forex MTF runtime, execution and validation

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

## Instrument boundaries
- Spot FX feed: any pair of two different ISO currencies, however it is selected (EURCHF, EUR/CHF, AUDCAD.s); the always-tracked set is GBPUSD, EURUSD, AUDUSD, NZDUSD, USDJPY, USDCAD, USDCHF, GBPJPY, EURGBP, EURJPY, AUDCAD. These use the validated Twelve Data/Alpha Vantage backend FX feed only; they never fall through to Bitget.
- FX-linked Bitget USDT perpetuals are discovered from the live Bitget contract catalogue, rather than hardcoded to GBPUSDT. Candidate fiat bases include USD, EUR, GBP, JPY, CHF, CAD, AUD, NZD, SGD, HKD, CNH/CNY, TRY, MXN, ZAR, BRL, PLN, SEK, NOK, DKK, HUF, CZK, RON and THB. Only contracts actually returned as active perpetuals by Bitget are exposed. These USDT-margined contracts are distinct instruments from spot crosses such as GBPUSD and EURGBP.\n- The Forex strategy recognizes the dynamically discovered FX-linked perpetual symbols. The user's Day Trading selection still determines which contracts the runner may trade; the exchange contract catalogue remains authoritative for listing status, sizing and precision.
- No Gold, crypto or non-FX symbol is accepted by the Forex strategy.

## Runtime
- `MarketRepository.forexKlines` obtains 1h and 5m closed candles from `/api/market/fx`; GBPUSDT uses Bitget only after active-contract catalogue verification.
- `AgentCycleRunner.runForex` is the dedicated FX runtime entrypoint.
- `DayTradingSquad.evaluateForex` calls the Forex council and strategy evaluator. It does not reuse the existing 15m crypto Day strategy.
- H4 candles are aggregated from complete UTC groups of four closed H1 bars.
- Five independent assessments are recorded: Atlas (H4 bias), Vega (H4 zone), Vector (H1 breakout/M5 confirmation), Lyra (fresh retest), Sage (independent H1 volatility regime).
- No simulated or stale candles are substituted when the feed is unavailable.

## Order approval
- Spot FX intents use `POST /api/orders/forex`.
- Server rechecks authenticated user, exact strategy ID, spot pair whitelist, fresh H4/H1/M5 evidence, current session, feed freshness, high-impact event block, capital, leverage and reward/risk.
- Spot FX endpoint is Demo-only. Live spot-FX orders are rejected until an FX-capable broker, instrument metadata, account/position verification and protective-order support are integrated.
- FX-linked USDT perpetuals are not sent through the spot FX endpoint. They use the Bitget perpetual route, require an active exchange listing and remain subject to the user's Day Trading selection, standard server approvals, contract sizing, account validation and attached protective orders. Forex-specific Live strategy version, sealed holdout fingerprint and explicit approval metadata remain required. The implementation does not auto-enable real-money trading or bypass server-side safety controls.
- Demo spot-FX positions are marked and exited using fresh validated FX 5m candles; Bitget positions continue to use Bitget tickers.

## Validation
- `ForexValidationRunner.backtestAll()` runs a separate chronological backtest per supported symbol.
- Entry is next M5 open. Stop is evaluated before target when both are touched in the same candle. Round-trip fee/spread/slippage cost is 0.18%.
- Fewer than 30 trades is `INSUFFICIENT_SAMPLE`; a positive expectancy, PF >= 1.2 and max drawdown <= 10% is only `PROMISING_REQUIRES_FORWARD_TEST`, never automatic live approval.
- `ForexValidationRunner.forwardTestAll()` independently evaluates every pair using current validated data and returns the five bot assessments. A signal still needs the server session/order approval.
- These are executable validation workflows. No claim of completed historical/forward results is made until the app runs them with live provider credentials and records the returned reports.
