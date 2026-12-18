# Dedicated GBPUSDUSDT perpetual universe

JP SIGMA FX is a single-instrument system. **The only instrument eligible for new entries, market scanning, strategy validation, backtesting and forward testing is Bitget's `GBPUSDUSDT` USDT perpetual.**

`GBPUSDT` is accepted only as a legacy alias and is normalized to `GBPUSDUSDT`. It is not treated as a separate contract.

## Instrument policy

| Instrument type | Policy |
|---|---|
| Bitget `GBPUSDUSDT` perpetual | Only tradable instrument |
| Other Bitget FX perpetuals | Removed from instrument catalogues and blocked at order and research boundaries |
| Crypto, metals, indices and other contracts | Not tradable |
| Spot FX | Market context only; spot order validation always refuses |
| Bitget Forex CFDs | Catalogue and pair selection return empty; CFD order route is hard-disabled |
| Correlated markets | May remain available as contextual evidence; never enter the tradable instrument universe |

## Only permitted strategy

`FOREX:MTF_BREAK_RETEST` — **GBPUSD Multi-Timeframe Strategy**:

1. H4 establishes directional trend and structural support/resistance zone.
2. H1 must close beyond the zone; a wick alone is not a breakout.
3. M5 must retest the broken zone and close with a directional rejection.
4. The same closed-candle evidence is required at the app and server execution boundaries.

All other strategy IDs, Forex scalping strategies, legacy 15m/1h retest agents, spot-FX execution and CFD execution are disabled for this system.

## Enforcement points

- Backend instrument listing: `_lib/forex-market.js`; only `GBPUSDUSDT` is listed.
- Backend order universe: `_lib/trading-universe.js`; old persisted selections and environment values cannot widen it.
- Backend strategy and session validation: `_lib/forex-policy.js` and `api/orders.js`.
- CFD and spot execution: `api/orders/forex-cfd.js` refuses every CFD order; `validateForexSpotIntent` refuses spot orders.
- CFD catalogue and saved CFD selection: both return empty.
- Research runner: `backend/scripts/selected-pairs.mjs` refuses manual or backend selections containing any other contract.
- Signal journal: `strategy/dept-run.js` accepts only the GBPUSDUSDT symbol, `day_vector` and the `forex_mtf_break_retest` strategy tag.
- Legacy FX retest scanner: `api/strategy/fx-scan.js` returns a disabled status without fetching market data.
- Android: `TradingUniverse`, `SelectedPairs`, `InstrumentParsers`, `ForexStrategyAssignments`, `ForexAutoTradePolicy` and `ForexValidationRunner` all enforce the same contract and strategy.

## Existing positions

This is an entry restriction, not a liquidation command. Existing non-target positions are not forcibly closed by this change. Existing position-management and close paths retain access to contract rules and single-symbol quotes where required, but no new non-target exposure may be opened.

## Sessions

The entry policy remains London and New York only. Backtest entry windows use the same two sessions so research does not qualify setups that the live entry gate would refuse.
