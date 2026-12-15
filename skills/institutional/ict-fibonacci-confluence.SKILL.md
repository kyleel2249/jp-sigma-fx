---
name: ict-fibonacci-confluence
description: Evaluate ICT liquidity and market-structure evidence alongside causal Fibonacci retracement and extension levels for every selected trading instrument.
version: 1.0.0
category: institutional
mode: advisory
execution_authority: none
---

# ICT and Fibonacci Confluence

## Purpose
Provide reproducible, closed-candle confluence evidence for existing scalping, day-trading and position strategies. This skill never creates an order, changes direction, overrides a strategy signal, or grants execution permission.

## Evidence
- Use only completed candles and confirmed swing pivots; never use future bars or repainting anchors.
- Assess higher-timeframe bias, liquidity pools and sweeps, BOS/MSS, displacement, FVG and order-block retests.
- Calculate retracements at 38.2%, 50%, 61.8%, 70.5% and 78.6%; treat 50% as a midpoint convention, not a Fibonacci ratio.
- Calculate 127.2% and 161.8% extensions as candidate objectives, not guaranteed targets.
- OTE is a confluence zone, not an entry trigger. A Fibonacci touch alone is never a trade signal.
- Score evidence transparently and report missing history or unavailable evidence instead of inventing a positive score.

## Instrument direction
Apply to any selected Bitget instrument with valid OHLCV history. Use the exchange's actual contract base/quote order. GBPUSDUSDT and EURUSDUSDT represent GBP/USD and EUR/USD. USDBRLUSDT represents USD/BRL; long means USD strengthening against BRL, not BRL strengthening against USD. Never silently invert a contract.

## Execution boundary
The existing strategy signal, configured trading sessions, timeframe, closed-candle breakout/retest or reversal confirmation, fresh market data, provider quota, account authorization, exchange contract rules, margin, exposure, governance and risk checks remain authoritative. For the current Forex strategy, London/New York confirmations and its existing timeframes remain unchanged. Evidence score is advisory and is recorded for audit/backtesting. Never bypass a refusal from a mandatory execution or integrity gate.

## Risk and exits
Do not enable loss-side stop-losses. Preserve the deployed take-profit-only TPSL configuration. Keep risk-reference sizing and liquidation-distance checks; explain that without a loss-side stop, losses can continue until manual close, take-profit or liquidation. Extensions may inform research targets but must not silently replace the configured TP/TP ladder.

## Validation
Measure every selected instrument, department, timeframe and session separately. Include actual maker/taker fees, the 2x conservative performance-cost stress, funding, spread, slippage and execution latency. Use out-of-sample and forward tests before promotion. Do not state that the strategy is profitable without validated evidence.

## Failure handling
- Reject malformed, unsorted, stale or incomplete candle input as unavailable evidence; never synthesize missing prices or candles.
- If there are too few confirmed pivots, return a zero-evidence result with an explicit reason rather than estimating an anchor.
- If an indicator calculation is non-finite, omit that evidence and record the cause.
- Retry data retrieval only through the existing validated provider chain and within its configured quotas.
- Keep the original strategy decision and all mandatory execution gates intact; an ICT/Fibonacci calculation failure must not invent a signal or authorize an order.

## Validation checklist
- Confirm all input candles are closed, chronologically ordered and valid OHLCV.
- Confirm pivots are only used after right-hand confirmation bars close.
- Verify long and short retracement/extension calculations against hand-calculated fixtures.
- Test currency contract direction, including inverse pairs such as USDBRLUSDT.
- Test every selected pair, department, timeframe and session separately.
- Compare baseline, baseline + ICT, and baseline + ICT + Fibonacci out of sample with real fees, funding, spread and slippage.
- Confirm evidence remains advisory and TP/SL settings, Live authorization and existing execution gates are unchanged.
