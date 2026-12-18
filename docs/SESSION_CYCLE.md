> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Session cycle: Asia range → London sweep → New York distribution

Day Trading setup owned by **Lyra** (`SessionCycleStrategy`, tag `session_cycle`). It runs on closed 15m candles, inside the Day Trading squad, and competes with the other Day setups on score after Lyra's risk policy (score ≥ 65, stop ≤ 1.7%, reward/risk ≥ 1.8R, one position).

## Source
This setup is taken from a short educational video about building a daily bias from the session cycle. It shows Asia building a range, London taking (or not taking) an Asia extreme, and New York then distributing. Its three scenarios are:

| Scenario | London | Expected New York |
|---|---|---|
| **A – London expanded** | Takes an Asia extreme and is still beyond it at the New York open | Distribute in the **opposite** direction of London's sweep |
| **B – London inside** | Takes neither Asia extreme | Sweep an Asia extreme itself, then distribute the **opposite** way |
| **C – London distributing** | Takes an Asia extreme and has already turned back through it | **Continue** London's distribution |

If London takes **both** Asia extremes, there is no clean bias and the setup does not trade.

## Rules as implemented
- **Sessions** (IANA zones, daylight saving handled; same as `SessionAmdIntelligence`):
  - Asia: Tokyo 09:00–15:00.
  - London: London 08:00 until the New York open.
  - New York entry window: 08:00–11:30 New York time.
- At least 80% of the expected 15m candles must exist in each of the Asia and London windows.
- **Bias is not an entry.** Inside the New York window, a 15m confirmation candle must:
  - have a body of at least half its range;
  - close beyond the extreme of the previous three candles;
  - close back inside the swept Asia level.
- **One trade per day:** only the first confirmation candle of the New York day signals.
- **Stop:** beyond New York's own extreme so far (the manipulation high or low), plus 0.1 ATR. It is clamped to 0.35–1.7%.
- **Target:**
  - the opposite Asia extreme;
  - or, if that is too close, the day's opposite extreme (Asia + London);
  - it must be at least 1.8R, and is capped at 4R.
- **Score:**
  - base 68;
  - +4 for scenario C (continuation) or B (New York's own sweep);
  - +6 when the confirmation candle's volume is at least 1.2× the 20-candle average;
  - +3 for 3R or more.
- **Exit management:** the stop attached at entry is the **trailing profit stop-loss** ([INTELLIGENT_TRAILING_STOP.md](INTELLIGENT_TRAILING_STOP.md)). It ratchets from the first favourable move, locks break-even plus costs at 0.5R and trails from 1R.

## Where it runs
- **Live and Demo:** through `DayTradingSquad` and the normal approvals, exposure, execution and protection gates.
- **Research and the Critic:** `DeptBacktester` runs the same squad, so the setup is backtested with the same `ProfitLockExit` model.
- **Server runner:** `runner/build.gradle.kts` compiles the same source, so server signals cannot drift.
- **Pausing:** add the tag `session_cycle` to the paused set.

## Limits
Crypto trades 24/7. The session cycle is a tendency of when liquidity arrives, not a law. Weekends and holidays can produce thin Asia or London ranges (these fail the coverage check), and a news-driven New York open can ignore the bias. The setup can only be judged through the backtester and Critic results; it is not a promise of profit.
