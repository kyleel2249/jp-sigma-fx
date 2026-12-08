# Forex MTF runtime, execution and validation

## Instrument boundaries
- Spot FX feed: GBPUSD, EURUSD, AUDUSD, NZDUSD, USDJPY, USDCAD, USDCHF, GBPJPY, EURGBP, EURJPY. These use the validated Twelve Data/Alpha Vantage backend FX feed only; they never fall through to Bitget.
- GBPUSDT is treated separately as a candidate Bitget USDT perpetual. Android verifies it is in the active Bitget contract catalogue before requesting its candles. It is not treated as spot FX. It is included in the new Day Trading default selection; existing saved selections remain user-controlled.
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
- Server rechecks authenticated user, exact strategy ID, spot pair whitelist, fresh H4/H1/M5 evidence, current London/New York session, feed freshness, high-impact event block, capital, leverage and reward/risk.
- Spot FX endpoint is Demo-only. Live spot-FX orders are rejected until an FX-capable broker, instrument metadata, account/position verification and protective-order support are integrated.
- GBPUSDT is not sent through the spot FX endpoint. In Demo, it requires an active Bitget listing, user Day Trading selection, and the existing Bitget Demo/governance route. Live submission remains blocked by the Forex runner pending complete server-side strategy/session approval metadata.
- Demo spot-FX positions are marked and exited using fresh validated FX 5m candles; Bitget positions continue to use Bitget tickers.

## Validation
- `ForexValidationRunner.backtestAll()` runs a separate chronological backtest per supported symbol.
- Entry is next M5 open. Stop is evaluated before target when both are touched in the same candle. Round-trip fee/spread/slippage cost is 0.18%.
- Fewer than 30 trades is `INSUFFICIENT_SAMPLE`; a positive expectancy, PF >= 1.2 and max drawdown <= 10% is only `PROMISING_REQUIRES_FORWARD_TEST`, never automatic live approval.
- `ForexValidationRunner.forwardTestAll()` independently evaluates every pair using current validated data and returns the five bot assessments. A signal still needs the server session/order approval.
- These are executable validation workflows. No claim of completed historical/forward results is made until the app runs them with live provider credentials and records the returned reports.
