> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Sessions and the learning loop

## Sessions (on by default, switch on the Trade tab)
| Session | Local hours | UTC in December |
|---|---|---|
| Asia (Tokyo) | 09:00-18:00 | 00:00-09:00 |
| London | 08:00-17:00 | 08:00-17:00 |
| New York | 08:00-17:00 | 13:00-22:00 |

Daylight saving is applied automatically. Sessions run every day (perpetuals trade at weekends too). New entries happen only inside a session, in Demo and Live. Open positions are always managed. Manual orders are not limited. Auto must be on.

## Study hour
For 60 minutes before each open the agents research, write, test and review strategies on up to 30 ranked pairs, one every 20 seconds, without placing orders. Pairs with a validated strategy are watched when the session trades.

## Loop
Research, code, test, trade, review. After a losing trade the Critic rewrites one rule at a time (up to 4 per review). A rewrite is adopted only if it passes the gates and the Breaker on sealed data. Unsolved losses are never retired: they stay queued and are reviewed again on newer candles. Rewrites are judged on backtests of current candles; this cannot guarantee profit.

With the Pure Strategy Test on, studied and rewritten strategies that are signalling take priority, then the indicator library. The library's own rules are fixed code; after its losses the Critic works on agent-written strategies for that pair.

## Records
Trade journal (TXT/PDF): reports with the strategy used, entries, trade activity, session and study notes, new ideas, rewrites (old and new rule), approvals and discards. Hypothesis Ledger (TXT/PDF): every discarded idea with rules and reason.

## Session reports
About two minutes after each session closes, a PDF report is written (results by mode, strategy and pair; every trade with its entry strategies; Critic rewrites; discarded, new and approved ideas; activity). A notification and an in-app pop-up offer the download; earlier reports are listed under History and downloads. A session with no activity gets no report. If Android stopped the app, reports for the last three days are written on the next launch.

## What the Critic can see
All Demo and Live trades in the journal. Live positions closed outside the app are imported from Bitget history (from 24 hours before the first run, at most 100 per check) with no strategy attached. The Critic runs while Auto is on.
