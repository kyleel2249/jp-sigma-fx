> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Forex H4/H1/M5 Breakout and Retest

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).
Strategy ID: `FOREX:MTF_BREAK_RETEST`.

## Scope
Dedicated instrument: the Bitget `GBPUSDUSDT` perpetual only (`GBPUSDT` is a legacy alias that normalizes to it). Every other instrument, including the other FX majors and crosses, Gold and crypto, is removed from the tradable universe. The earlier multi-pair whitelist no longer applies.

## Workflow
1. Atlas / H4 Trend Agent: establish directional bias from completed H4 structure and EMA20/EMA50 alignment.
2. Vega / H4 Zone Agent: identify the prior 20 completed H4 candles' structural high/low as resistance/support.
3. Vector / H1 Structure Agent: require a completed H1 candle body close beyond the H4 zone; wick-only breaks do not qualify.
4. Lyra / Retest Agent: monitor return to the broken zone, breakout freshness and session suitability.
5. Vector / M5 Confirmation Agent: require a completed M5 directional rejection candle at the retest zone.
6. Sage: independent regime, macro/event context and validation veto.
7. Execution Agent: route only after central session, Critic/strategy approval and risk gates.

## Direction
- Long: bullish H4 bias, H1 close above H4 resistance, M5 retest and bullish rejection.
- Short: bearish H4 bias, H1 close below H4 support, M5 retest and bearish rejection.

## Execution boundary
The Kotlin evaluator emits a Day signal attributed to `day_vector`; existing central approvals remain mandatory. Market-data availability does not prove broker execution support. GBPUSD and other spot-FX pairs remain paper/research-only until an FX-capable execution adapter, symbol metadata, sizing and server-side order validation exist. GBPUSDT may route to a USDT perpetual only after the exchange confirms that exact contract is listed and tradable. Backtest and forward-test each pair/session independently before live promotion.

## Assignments
| Existing bot | ID | Responsibility |
|---|---|---|
| Atlas | `day_atlas` | H4 trend and directional structure |
| Vega | `day_vega` | H4 support/resistance zones and liquidity |
| Vector | `day_vector` | H1 structural close-breakout and M5 entry confirmation; signal owner |
| Lyra | `day_lyra` | Session suitability and retest freshness |
| Sage | `day_sage` | Macro, regime and independent validation |
| Execution Agent | `execution_agent` | Central order execution after all approvals |

Critic audits this strategy separately for every pair and session.

## Entry filters (refusal only)
Implemented in `trading/ForexEntryFilters.kt`; they can block an entry but never create one.
- **FX market hours:** no entries from Friday 22:00 to Sunday 22:00 UTC (strategy evaluator and the CFD scalp runner).
- **Failed breakout:** any H1 candle after the breakout that closes back inside the H4 zone by more than 0.1 H1 ATR cancels the setup. Previously only the latest H1 close was checked.
- **Anti-chase:** an M5 entry more than 0.8 H1 ATR beyond the broken zone is skipped; the retest must be the entry, not the run-away.
- **Currency-specific news (Oracle):** the economic calendar was USD-only. `DeptRecords.currencyBlackout` now re-reads the cached weekly calendar for both currencies of the pair (e.g. GBP and USD), so GBP/EUR/JPY releases block GBPUSD/EURUSD/USDJPY entries. Status `NEWS_BLACKOUT`.
- **Helpers ready for execution adapters:** `usdExposureRefusal` (at most two positions pointing the same way against the US dollar) and `spreadRefusal` (8 bps). These are tested but not yet called from the order path; wiring them needs the open-position and quote feeds of the CFD route.

Tests: `ForexEntryFiltersTest` (7 cases, run). Not tested here: the Android build and instrumented flows (CI only); no backtest of the added filters has been run.

## Forex pair universe on the Trade page
The Trade page's **FOREX • BITGET** card lists every forex market Bitget exposes, with prices, and each can be ticked for **Scalp** and/or **Day**:
- **USDT perpetuals** (e.g. `GBPUSDUSDT`, `EURUSDUSDT`, `USDJPYUSDT`): read from the exchange contract list, so new FX contracts appear without an app update. Price, 24h change and funding come from the Bitget tickers. Selection is stored in the normal pair selection (`PairStore`), so the existing server universe, risk and governance checks apply. Day-squad scans of these contracts use the H4/H1/M5 break-retest council on closed candles (`evaluateForexPerpetual`); Scalp uses the regular Scalping department.
- **CFD pairs**: the account's enabled forex CFD catalogue with live bid/ask (`ForexPairStore`, Scalp and Day runners as before).
- Filters: All / Major / Selected, search, and All Scalp / All Day / Clear for the pairs shown.
- Scan cap: each scan covers at most the Department scan cap; pairs are taken least-recently-scanned first so a large selection is rotated through rather than starving the tail.

Symbol recognition (`ForexMarketUniverse.isBitgetForexPerpetual`) previously accepted only `GBPUSDT`-style names, so Bitget's actual `GBPUSDUSDT` contracts were treated as unknown. Both naming styles are now accepted (`ForexMarketUniverseTest`, 4 cases, run).

Not verified: which FX perpetuals Bitget currently lists for your account and whether API order placement is enabled for them; the Android build (CI).

## GBP/USD contract name
Bitget lists GBP/USD as `GBPUSDUSDT`. A plain `GBPUSDT` contract does not exist: Bitget's candles endpoint answers it with HTTP 400 (seen in the CI runner log). The default selection, department suggestions and server allow-list therefore use `GBPUSDUSDT`. Saved selections that still say `GBPUSDT` are migrated to `GBPUSDUSDT` when read (app `TradingUniverse.clean`, server `normalizeSymbols`). Orders that name `GBPUSDT` are refused rather than rewritten.
