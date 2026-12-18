> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Intelligent trailing stop-loss

The trailing-stop manager is part of the position-management loop, not an entry signal.

## Policy
There is one stop per trade: the stop-loss attached to the entry order **is** the trailing profit stop-loss.
- It is placed at the strategy's structural distance; that distance (1R) is preserved as the risk basis for the life of the position.
- From the first favourable move it ratchets behind the best price at the initial risk distance (stage `TRAILING_FROM_ENTRY`), so the open risk shrinks with every new high (long) / low (short).
- At +0.5R favorable excursion, lock a break-even stop plus a configurable 0.08% price buffer as a conservative fee allowance.
- At +1R, activate a volatility/structure trail using 1.5 ATR and the recent eight-candle swing extreme with a 0.15 ATR structural buffer.
- Minimum trail distance is 0.15% of price; ATR multiplier is bounded to 0.5–4.0 and fee buffer to 0–0.5%.
- Stop movement is monotonic: long stops can only rise; short stops can only fall.
- Stops are not moved through the current quote. Live stops are rounded to venue tick size in the protective direction.

## Demo and simulators
Demo exits label `TRAILING PROFIT SL HIT` (stop in profit), `TRAILING SL HIT (reduced loss)` (ratcheted but still behind entry) or `STOP LOSS HIT` (untouched initial stop). Backtesters, the desk lab and the shadow book use `ProfitLockExit`, whose `trailingEntryStop` follows the best close the same way.

The app-scope position manager refreshes 5m candles and market price on its three-second management cycle. It updates the active position's stop, emits a bot activity event, persists high-water/stop state, and closes the Demo position when the trailing stop is crossed.

## Live Bitget
The background execution router reconciles open positions every ten seconds. It uses the position's original risk basis and persisted favorable-price high-water mark, then requests a tighter stop through the same account route that opened the position:
- Backend route: authenticated POST /api/positions/trailing-stop.
- Direct route: signed exchange request using that venue's saved API credentials.
- The backend verifies the existing position, direction, mark-price side, and monotonic improvement before sending the exchange amendment. An existing stop may tighten anywhere behind the mark (including while still below entry); a position with no stop may only receive a profit-locking stop.
- The router records a new stop only after an exchange confirmation. A rejected or uncertain amendment leaves the previously confirmed exchange stop authoritative.
- Existing take-profit is preserved. The exchange remains responsible for stop execution if the phone/app disconnects.

## Important limits
- The 0.08% fee allowance is a conservative default, not a personalised fee calculation; actual fees, funding, spread and slippage vary by account and venue.
- ATR/structure levels are heuristics. They do not guarantee a profitable exit.
- A fast gap, exchange outage, rejected amendment, or market slippage can produce an exit worse than the displayed stop.
- The backend route uses the configured backend exchange account; direct execution uses the saved device credentials. The router does not cross-fallback between different accounts for stop amendments.
- Bitget position stop updates use the documented place-tpsl-order position-loss plan API. Existing exchange stop orders can remain as farther-out protective triggers until the position closes.