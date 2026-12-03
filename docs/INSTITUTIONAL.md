# Institutional Market Intelligence, scalpers and day traders

Package `com.scalper.bot.desk.intel` (engines) plus `desk/Institutional.kt` (agents) and `desk/Laboratory.kt` (research).
Pure Kotlin, no Android dependency, unit tested (`InstitutionalTest`). Every engine is **causal**: the value at bar `i` uses
only bars up to `i`. `InstitutionalTest.everyIntelligenceSeriesIsCausal` recomputes everything on a truncated series and
requires identical output, so the lab can backtest these agents without look-ahead.

## Intelligence

| Area | Engine | What it produces (per bar) |
|---|---|---|
| Liquidity mapping | `LiquidityEngine` | buy-side / sell-side pools, equal highs/lows (touch counts), stop-run and sweep flags with depth in ATRs, prior-day high/low as day-level pools, inducement (minor-swing trap against trend), liquidity voids (unfilled gaps) |
| Order flow | `OrderFlowEngine` | delta, aggression, CVD, delta divergence, absorption (with score), imbalance runs, volume z-score |
| Institutional structure | `StructureEngine` | BOS, CHoCH/MSS, trend, displacement, order blocks and fair-value gaps with first-touch mitigation |
| Liquidity and auction | `AuctionEngine` | session VWAP and z-score, developing POC/VAH/VAL, HVN/LVN, previous-day value, value migration, acceptance and rejection, local POC |
| Market depth | `DepthTracker`, `DepthGate` | spread, top-of-book imbalance, depth change, spoof-aware filtering, scalper veto |
| Market regime | `RegimeDetector` + `VolState` + sessions | trend / range / volatile / low liquidity, compression / expansion, Asia / London / New York open flags |
| Multi-timeframe | `Resampler`, `MultiTimeframeEngine` | higher-timeframe (12x and 48x bars) trend, last structure break, liquidity targets and voids, mapped onto lower-timeframe bars using only **completed** higher bars |

`IntelCache.of(series)` computes everything once per series.

## Data honesty

* **Order flow is a candle proxy** unless real taker volume is supplied (`BarFlow`). Delta is inferred from where each candle
  closed in its range, so absorption and divergence are proxies, and agent descriptions say so. No tape data exists for backtests.
* **Volume profiles spread candle volume evenly across the candle range.** It approximates a true profile.
* **Market depth cannot be backtested** (no order-book history). It is therefore a live confirmation and a veto, never a
  lab-validated entry. `TradingDesk.scan(..., depth)` applies it; without a reading nothing changes.
* The desk is still not connected to order execution. It produces signals, scores and lifecycle events.

## How the two departments use the intelligence

| Intelligence | Scalpers | Day traders |
|---|---|---|
| Liquidity sweeps | `INST_SWEEP_SCALP`: sweep, then micro BOS/CHoCH with order-flow confirmation | `INST_SESSION_LIQUIDITY`: prior-day / day-level sweep plus structure shift |
| Order-book imbalance | veto on wide spread or opposing book, confidence boost when aligned | confidence adjustment only (supporting confirmation) |
| CVD and delta | `INST_DELTA_SCALP`: divergence while stretched from VWAP | confirmation inside other agents |
| Absorption | `INST_ABSORPTION_SCALP`: absorbed volume at a liquidity or value level, confirming close | n/a |
| FVG | `INST_FVG_SCALP`: first retrace into a fresh gap with micro and higher-timeframe agreement | higher-timeframe voids as targets (exposed in `Htf`) |
| BOS / CHoCH | micro structure confirmation | `INST_STRUCTURE_OB`: first retest of an order block formed by an impulsive BOS |
| Volume profile | `INST_AUCTION_SCALP`: reversion to local POC | `INST_VALUE_AREA`: previous-day value rejection or acceptance with migration |
| VWAP | execution reference inside scalpers | `INST_VWAP_TREND`: pullback to VWAP on a higher-timeframe trend day |
| Market regime | every institutional style is muted in low-liquidity and unknown regimes by the desk's regime gate | `INST_REGIME_ADAPTIVE`: continuation in trends, value-edge fades in ranges, expansion breakouts after compression |

The ten agents join the existing `Department.SCALPING` and `Department.DAY_TRADING`, so research, probation, verified-only
leaderboard, suspension and re-qualification apply to them unchanged. Each reuses `StyleParams` with documented meanings (see
the KDoc on each builder in `Institutional.kt`).

## Strategy Research Laboratory

`StrategyLaboratory.testAll` researches every strategy separately (own seeded search, design / validation / sealed split).
`LabConfig.costs` (`CostModel`) is applied to every run, including promotion decisions made by `TradingDesk.research`:

* fees per side and slippage (as before);
* **funding**: percent of notional per 8-hour boundary crossed (`signedFunding` lets shorts receive);
* **latency**: extra adverse slippage, `sqrt(latency / bar length) x mean absolute bar move` (a random-walk approximation).

Funding and latency figures are stress assumptions, not measured exchange data. A promoted strategy is re-run on the sealed slice
under base costs, doubled fees and slippage, funding, latency, and all combined (`survivesStress` needs a positive net and profit
factor >= 1 under the combined case). Sealed trades are split by the regime at entry. A rejected strategy keeps its sealed
regime split but, as its parameters are not retained, has no stress scenarios.
