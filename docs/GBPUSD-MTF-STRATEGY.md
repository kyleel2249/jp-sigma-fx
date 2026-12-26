# GBPUSD Multi-Timeframe Strategy (FOREX:MTF_BREAK_RETEST)

Sole entry strategy. Bitget GBPUSDUSDT USDT perpetual, long and short. Closed candles only.

| Step | Rule |
| --- | --- |
| H4 bias | EMA20 vs EMA50, price on the same side of EMA50; neutral means no trade |
| H4 zone | High/low of the preceding 20 completed H4 candles |
| H1 breakout | Directional close beyond the zone by at least 0.05 ATR, within 8 candles |
| M5 retest | Within 0.35 ATR of the zone, within 12 candles |
| M5 rejection | Wick at least 30%, close in the outer 35%, 3-candle grace |
| M15 quality | Aligned: allow. Weakening: allow, lower score. Extending pullback: wait. Reversal: reject. Too little data: defer |
| Target | 2R from the structural reference |

## M15
`ForexM15Quality` builds M15 candles from the closed M5 series. `FxBreakoutRetest` is run for its observation only and has no
order authority.

## Duplicates
A setup is identified as `contract:side:level`. One accepted or unknown-outcome order holds it for 24 hours on the phone.
A definite refusal frees it.

## Stop-loss
No stop-loss is attached at entry (`EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY = false`). The structural reference only sizes
the target. A losing position stays open until it is closed or liquidated.
