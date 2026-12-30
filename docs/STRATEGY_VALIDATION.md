# GBPUSDUSDT strategy validation and performance status

JP SIGMA FX trades one contract only: **Bitget GBPUSDUSDT USDT perpetual**. Two entry strategies are permitted: the GBPUSD Multi-Timeframe Strategy (FOREX:MTF_BREAK_RETEST) and the Momentum Scalper (FOREX:SCALP_EMA_MOMENTUM, M5 EMA trend with an M1 pullback). Both may trade LONG or SHORT.

## Keep market conditions and strategy performance separate

These are two independent dimensions and must never be merged into one status.

### Market condition (what the market is doing now)

- `TRENDING`
- `RANGING`
- `VOLATILE`

The market-condition detector describes current GBP/USD price behaviour. It may be recorded against each trade and used by the MTF setup/evidence logic. A regime label is not a strategy-performance verdict and must not permanently reject the strategy.

### Strategy performance (what the evidence says about the strategy)

| Status | Meaning | Trading treatment |
|---|---|---|
| `UNPROVEN` | No reliable or sufficient performance sample yet. | Eligible to collect controlled Live evidence. Not a rejection. |
| `PROMISING` | Early positive evidence, but full validation is incomplete. | Eligible to continue controlled Live evidence collection. |
| `VALIDATED` | Historical, out-of-sample and required forward evidence satisfy the configured validation criteria. | Eligible under the normal execution and exchange gates. |
| `FAILED` | Sufficient measured evidence demonstrates genuine strategy failure. | Strategy is suspended/rejected until an explicit review and release. |

Low trade counts, absent historical coverage, missing research snapshots, stale validation reports, and missing weekend rankings do not establish that the strategy has failed. They must be reported as `UNPROVEN` or technical/data status, not `FAILED`.

## Approved strategy rules

1. **H4:** determine directional bias and structural support/resistance zones using closed candles.
2. **H1:** require a candle close beyond the H4 structural zone. A wick-only break is insufficient.
3. **M5:** require a retest of the broken zone followed by a closed directional rejection candle.
4. **Entry:** submit only for GBPUSDUSDT after the setup is rechecked by the existing execution and server approval paths.
5. **Sessions:** any session (Asia, London, New York).

Spot GBPUSD or correlated FX quotes may be used as contextual market data where explicitly configured. They are not tradable instruments and cannot create an order intent.

## Validation and controlled Live evidence

The Android `ForexBacktester` replays the same H4/H1/M5 strategy on GBPUSDUSDT perpetual candles. It uses closed candles, next-M5-open entries, the existing configured transaction-cost assumptions, and London/New York entry sessions.

A low or missing backtest sample does not block the strategy from collecting controlled Live observations. The app records closed Live outcomes against the strategy after validation. A sufficiently sampled adverse Live forward result can suspend the strategy; an incomplete sample remains `UNPROVEN` or `PROMISING`.

Only an evidence-backed, sufficiently sampled performance failure is added to the sticky rejected registry. Market regime counts are retained for attribution but are not a strategy pass/fail requirement and are not a standalone live-entry veto.

## Execution controls remain mandatory

Allowing an `UNPROVEN` or `PROMISING` strategy to collect evidence does not bypass:
- GBPUSDUSDT perpetual-only instrument validation;
- explicit Live mode and account UID authorization;
- Bitget contract availability, minimum/maximum quantity, tick precision and leverage limits;
- account/margin acceptance and exchange order validation;
- current quote freshness, spread/slippage and exchange connectivity;
- closed-candle H4/H1/M5 setup confirmation;
- session policy (Asia-Pacific, London, New York);
- existing Critic/audit, order idempotency, ambiguous-order reconciliation and position-management controls.

A missing exchange requirement or failed execution-integrity check still blocks that order. Strategy-performance status does not override these controls.

## Research and ranking

The old backend 15m/1h retest research model is not the approved MTF strategy and is retired from strategy scoring. Its results must never be relabelled as GBPUSD MTF evidence. The weekend compatibility report publishes no eligible or benched strategy; rankings remain advisory and cannot veto a valid MTF signal.

The performance status is derived from the dedicated MTF validation and Live outcome records. The market-condition label is stored and reported separately.
