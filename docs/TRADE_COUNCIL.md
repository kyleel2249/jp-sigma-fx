> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Trade council

A council of eight seats reviews every trading session (London, New York and the others in the session schedule) shortly
after the close, before the session PDF is written. Missed sessions are reviewed when the app next runs. It is rule-based:
every vote comes from recorded trades, orders, agent decisions and backtests. It calls no language model.

| Seat | Reviews | Objects when |
|---|---|---|
| Trade Auditor | every closed trade | records process faults and raises action items |
| Decision Auditor | approvals, disapprovals, analyst accuracy | raises an action item after 5 repeats of a blocker |
| Forward Tester | last 40 Demo trades (min 12) | net negative and profit factor below 0.9 |
| Live Auditor | last 8 Live trades (min 5) | net negative and profit factor below 0.8 |
| Backtester | 1000 recent candles per department pair (min 10 trades) | net negative and profit factor below 0.9 |
| Risk Officer | last 20 trades | drawdown above 6% or 4 Live losses in a row |
| Execution Officer | the session's Live orders | 3 or more rejected or unconfirmed on a symbol |
| Chair | all votes plus the standing ruling | see below |

## Rulings
| Ruling | Live effect | How it happens |
|---|---|---|
| Approved | none | Forward Tester supports, with at least one more supporting vote and no objection |
| Observe | none | not enough evidence either way |
| Probation | half capital (not below 1 USDT) | any objection; backtest or execution alone can go no further |
| Benched | automated Live orders refused | two or more performance objections, at least one from Demo or Live results |

A benched strategy returns to probation only when 12 or more **new** Demo trades since the bench are profitable and neither
the backtest nor new Live results object. Department pairs earn those trades only while the app runs in Demo. You can also
lift a probation or bench by hand on the council card.

Rulings never loosen another gate (promotion, safety, risk, session or exchange checks), never restrict Demo and never
apply to manual orders. Switch "Rulings control Live orders" off to make the council advisory. Backtest and Demo results do
not guarantee profit.

## Where to read it
Trade tab > Trade council. Full minutes are Part 9 of each session PDF; a one-line summary goes to Telegram if configured.
