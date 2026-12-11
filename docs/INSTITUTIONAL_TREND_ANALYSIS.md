# Institutional Trend Analysis Engine

The Kotlin engine provides deterministic, closed-candle trend context. It is decision support only and cannot submit orders or override existing account, instrument, session, strategy approval, SafetyGate, portfolio risk, or exchange execution checks.

## Evidence families

- Structure: confirmed pivot swing sequence (higher highs/higher lows or lower highs/lower lows).
- Directional momentum: EMA20/EMA50 separation and normalized EMA slope.
- Participation: direction of the latest closed candle with relative-volume confirmation.
- Volatility/path efficiency: net movement relative to travelled path.
- Price location: close relative to EMA20 normalized by ATR.

The engine deliberately reports independent evidence families rather than counting correlated indicators as independent votes. It reports direction, strength, confidence, heuristic continuation and reversal-risk scores, ATR%, state and reasons/warnings. These scores are not calibrated probabilities and must not be interpreted as likelihoods until calibrated and validated on independent out-of-sample data.

## States

STRONG_UP, UP, STRONG_DOWN, DOWN, SIDEWAYS, PULLBACK, TRANSITION, INSUFFICIENT_DATA.

## Multi-timeframe policy

Higher/middle agreement establishes directional bias. Higher/middle conflict returns TRANSITION and neutral direction. A lower-timeframe counter-move against aligned higher/middle trends is labelled PULLBACK; it is not treated as a fresh opposite trend or an entry signal.

## Integration

The shared StrategyIndicatorLibrary publishes a trend-analysis signal alongside existing independent strategy families. It is an analytical vote only. Scalping/day-trading execution still depends on their existing closed-candle setup, strategy governance, session, risk and exchange approvals. Missing/invalid data produces neutral/insufficient results, never an optimistic fallback.

## Validation

Unit tests cover rising/falling markets, insufficient and out-of-order candles, lower-timeframe pullbacks, and higher/middle conflicts. Backtests and forward tests must still establish net-of-cost expectancy before any strategy promotion.
