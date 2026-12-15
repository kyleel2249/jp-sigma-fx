# ICT + Fibonacci confluence across selected pairs

The ICT/Fibonacci confluence module is instrument-agnostic. It consumes completed OHLCV candles and a direction supplied by an existing strategy; it does not own order direction or execution authority.

## Coverage

- Bitget USDT perpetual pairs selected in the Scalping and Day departments: the shared department evaluator enriches both strategy outputs.
- Selected Forex perpetuals on the dedicated H4/H1/M5 Day path: confluence is calculated on the completed M5 series.
- Selected Bitget Forex CFDs in the Day MTF runner and Scalp M1 runner: confluence is attached to execution evidence.
- The Forex break/retest engine records the same evidence in its order audit.
- The skill is included in the shared SkillRegistry assignment, so every registered agent and bot receives the analytical responsibility. Specialist assignments remain in place.

The current trading universe remains the user's selected Bitget Forex-linked USDT perpetuals plus separately selected Forex CFDs. The feature does not silently add markets to a user's selection. For any newly supported market class, the same evaluator can be called with that market's validated closed-candle Series and the existing strategy's direction.

## Signal contract

1. Existing strategy establishes direction and setup qualification.
2. ICT/Fibonacci evaluates confirmed pivots, liquidity sweeps, BOS/CHoCH-MSS, displacement, FVG/OB retests, OTE retracement and 127.2%/161.8% extensions.
3. Evidence is attached to the audit/session evidence and agent context.
4. The score is advisory; it does not veto otherwise valid strategy entries or bypass existing confirmations.
5. Existing session, timeframe, data freshness, provider quota, account, contract, margin, exposure, governance, risk and execution checks remain authoritative.

## Operational invariants

- Existing London/New York confirmations and existing strategy timeframes are unchanged.
- Existing breakout close, directional trend, reversal/retest and rejection confirmations remain intact.
- No provider fallback invents candles or ignores provider quotas.
- No changes are made to Live enablement, stop-loss settings, or TP/SL configuration.
- No new stop-loss behavior is introduced by the confluence module.
- Fibonacci levels are evidence and candidate objectives only; they do not silently overwrite configured TP/SL settings.
- The 2x performance-cost assumption remains separate from actual Bitget fees.

## Validation

Run Android unit tests and backend tests. Test every selected symbol independently, including inverse quote conventions such as USDBRLUSDT. Compare existing strategies, strategies + ICT, and strategies + ICT + Fibonacci using out-of-sample and forward tests with real spread, commission, funding and slippage. A score is not a probability and no profitability claim is made without those results.
