# Evidence, discarded ideas and controlled Live testing

JP SIGMA FX has one trading instrument and one entry strategy:

- Instrument: `GBPUSDUSDT` Bitget USDT perpetual.
- Strategy: `FOREX:MTF_BREAK_RETEST` — GBPUSD Multi-Timeframe Strategy (H4/H1/M5).

## Independent labels

Market condition describes the environment: `TRENDING`, `RANGING`, or `VOLATILE`.

Strategy performance describes accumulated evidence: `UNPROVEN`, `PROMISING`, `VALIDATED`, or `FAILED`.

A market condition is never a strategy-performance status. A strategy is not failed because it has not yet traded in every market condition or because one regime has too few observations.

## Evidence dispositions

- **UNPROVEN:** no reliable or sufficient sample. Continue controlled Live evidence collection.
- **PROMISING:** early positive evidence, but validation is incomplete. Continue collecting evidence.
- **VALIDATED:** the dedicated strategy has passed its configured historical/out-of-sample validation and the required forward evidence.
- **FAILED:** sufficient measured evidence demonstrates genuine strategy failure. Only this evidence-backed state may create a sticky strategy rejection.
- **TECHNICAL/DATA ISSUE:** report the exact feed, candle, exchange or reconciliation failure. Do not mislabel a technical issue as a losing strategy.

## Controlled Live evidence

The app records actual closed Live outcomes for the dedicated strategy. An incomplete forward sample is not a pre-trade veto. Once the configured minimum forward sample exists, materially adverse results can suspend the strategy for review.

The strategy may only collect Live evidence after the normal independent controls pass. These include instrument identity, authenticated Live authorization, current market data, valid closed-candle setup, London/New York session, exchange contract rules, quantity/tick/leverage constraints, account/margin acceptance, execution integrity, Critic/audit and reconciliation.

This change does not remove or weaken exchange and execution requirements. It removes the incorrect assumption that lack of strategy-performance evidence is itself a reason to reject an otherwise valid setup.

## Research integrity

The retired generic 15m/1h retest model and its alternative strategy variants are not valid evidence for the H4/H1/M5 GBPUSD MTF strategy. The compatibility research workflow now reports the MTF strategy as UNPROVEN unless dedicated evidence is supplied and never publishes a benched status merely because the sample is incomplete.
