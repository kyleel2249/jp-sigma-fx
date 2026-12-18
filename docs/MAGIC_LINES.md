> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Magic Lines (Vega)

Source: the video "The Magic Lines" (the_rumers8, 2026-12-05). The method was read from the on-screen captions and
chart annotations; the audio was not transcribed, so the parts below are what the captions and charts show.

## The method
1. **1h chart, four lines.** The previous swing high and swing low, plus the next swing high above and the next swing
   low below them: two upper lines, two lower lines.
2. **Who is in control.** Price at the upper lines: sellers, only sells, target the lower lines. Price at the lower
   lines: buyers, only buys, target the upper lines. Price in the middle: do nothing (no guessing).
3. **15m confirmation.** The first candle that closes green around a lower line (red around an upper line). The next
   candle crossing the high of that first candle (low, for sells) is the entry.
4. **Exits.** Stop just underneath the first green candle and the line it tested. Target: the opposite line.

## How it is built into the app
`trading/MagicLinesStrategy.kt` is pure Kotlin on closed 15m candles. The 1h lines are rebuilt from completed hours
only (a pivot needs three later closed hours, so there is no look-ahead). Day Trading squad bot **Vega** owns the signal
(`DayTradingSquad`), so it passes through everything a Day signal already passes through: Vega's score, stop and
reward/risk policy and daily-loss breaker, the tag scorecard pause (`magic_lines`), department position limits, news
blackout, session gates, the Day-squad Live switch and promotion gate, the risk guard, correlation and funding filters,
and the exchange-side stop-loss and take-profit on Live orders.

| Video | Code |
|---|---|
| swing highs/lows on 1h | 3-hour pivots on completed 1h candles (`PIVOT = 3`) |
| "next high above / next low below" | earlier pivot more extreme than the first line by at least 0.5 ATR |
| price in the middle: no trade | price must be in the outer 30% of the span between the inner lines |
| first green candle around the line | candle in the last three touched the line (0.25 ATR tolerance) and closed above it, within 1.5 ATR |
| next candle crosses its high | next candle must also CLOSE above that high (closed candles only) |
| stop just underneath | below the lowest low of the last four candles minus 0.1 ATR; 0.40% to 2.0% |
| target the upper line | opposite inner line; needs at least 1.8R and is capped at 5R |

## Not proven
The video shows examples, not statistics. Nothing here is backtested. Run it on Demo first and let the Day squad's
forward records and the promotion gate decide when it may go Live.
