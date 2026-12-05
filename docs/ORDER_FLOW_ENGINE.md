# Order-flow engine

Order-flow figures come from real exchange trade prints and the live order book. Candle-shape estimates are kept only as a labelled, weak fallback.

## Data path

1. **Prints.** The Bitget public stream (`trade` channel) pushes every print into `OrderFlowHub` as it arrives. REST `market/fills` polling is the fallback when the stream is not running.
2. **Aggressor side.** `AggressorClassifier` uses the exchange-reported taker side. If a print has no side, it uses the quote rule (at or above the ask / above the mid = buyer; at or below the bid / below the mid = seller), then the tick rule. Each print records which rule decided it.
3. **Coverage.** `FeedCoverage` tracks when the feed was unbroken: stream messages within 15 s of each other, or REST polls that overlap prints already seen. A window counts as *complete* only inside coverage. Otherwise it is *sampled*, and confirmation thresholds are stricter.
4. **Rolling CVD.** `TradeTape` keeps one-second buckets for 15 minutes and serves CVD over 1, 5 and 15 minutes, the CVD slope, the share of volume with an exchange-reported side, and the signed volume of the largest prints.
5. **Per-candle flow.** `FlowBarRecorder` aggregates buy and sell aggressor volume per minute and serves any multiple (1m, 15m, …). Candles not fully covered are flagged and fall back to the proxy.
6. **Depth changes.** `DepthFlowTracker` processes every `books15` update. It computes Cont–Kukanov–Stoikov order-flow imbalance (OFI) at the touch and per-level liquidity changes. Size leaving the book is split into *consumed* (matched by prints at that price) and *cancelled*.
7. **Measured absorption.** `AbsorptionMeter` attributes aggressive prints to the resting level they hit. It reports absorption only when all of these hold:
   - At least 1.5× the average displayed size traded there within 30 s.
   - That level took at least 25% of that side's aggression.
   - Price did not trade through the level by more than 1 bp, and the opposite touch never crossed it.

## Bases

Every per-candle value from `OrderFlowEngine` carries a basis (`FlowBasis`):

- `MEASURED`: prints plus the book (absorption).
- `PRINTS`: real aggressor volume (absorption, CVD divergence).
- `PROXY`: candle shape. Not order flow.

The scalping department triggers only on measured or print-based evidence. Proxy absorption and divergence add a few points and are labelled `_proxy`.

## Limits

- **No historical prints.** Historical trade prints are not available at the volume needed, so backtests (strategy backtester, desk lab, department backtester) still use candle proxies for these features. Their results for absorption and divergence are indicative only.
- **Desk agents.** Desk agents are lab-validated on those proxies and still evaluate on them live.
- **Session gates.** CVD and tape confirmations for the session gates use the rolling tape (`TapeReading.cvdConfirms` / `aggressionConfirms`).
