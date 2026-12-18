> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Forex MTF break/retest: retest window and late-scan tolerance

Why this exists: the H4/H1/M5 evaluator is a rare, sequential pattern. It also lost qualifying setups when a scan arrived a little late
(pair rotation under the department scan cap, a delayed cycle), because the retest was searched only in the last 6 M5 bars and the
rejection had to be the single latest closed M5 candle.

## What changed
- `ForexMultiTimeframeBreakRetest.RETEST_LOOKBACK` is 12 M5 bars (one hour), up from 6. The Forex council's Retest Agent (Lyra) reads the
  same constant, so Vector and Lyra cannot disagree about a touch of the broken zone.
- The rejection close may be the latest closed M5 candle or either of the two before it. It must close beyond the broken zone with a body
  in the trade direction, show the same wick share (30%) and close location (65%) as before, and the zone must have been touched at or
  before that candle.
- The signal is keyed to the confirming candle's open time, so the same rejection cannot be signalled again on a later scan.
- When the confirming candle is not the latest one, the signal reasons say how many M5 candles ago it closed.

## Unchanged
H4 EMA20/EMA50 trend, closed H1 body breakout beyond the prior 20 H4 bars, market-closed refusal, failed-break refusal, anti-chase
(checked on the current price, so an extended move is still refused), the 2% structural stop cap, 2R target, council unanimity (or the
Open bypass), session limits, news blackout, spread and exposure limits, and every Live governance gate.

## Not verified here
The Android Gradle build and unit tests (CI). No backtest of the wider window has been run, so its effect on signal quality is unmeasured;
forward-test it in Demo before relying on it in Live.
