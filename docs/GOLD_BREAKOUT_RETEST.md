# Gold break-and-retest agents

> **Current universe:** only `gold-xautusdt` (XAUTUSDT) runs. The XAUUSD and cross agents below are kept in the app code but are inactive because their contract is outside the XAUT/SOL/SOPH universe.

## Rules (15m, closed candles only)
1. Strong move: at least 2.0 ATR over the 12 bars before the zone.
2. Zone: the next 12-bar consolidation, no taller than 3.0 ATR.
3. Breakout: a candle body (50%+ of its range) that **closes** more than 0.1 ATR outside the zone. Wicks do not count.
4. Retest: a later candle returns to within 0.25 ATR of the broken level, within 24 bars.
5. Rejection: a candle in the breakout direction closing outside the zone, with a 35%+ rejection wick or an engulfing body.

Filters: 1h close / EMA50 / EMA200 aligned with the trade; the setup is dropped if price returns more than 35% into the range.
Stop: beyond the retest extreme and level plus 0.2 ATR. Target: 2R.

## Agents

| Agent | Signal market | Contract ordered | In app | Server scheduler |
|---|---|---|---|---|
| gold-xauusd | Bitget XAUUSDT | XAUUSDT | yes | yes |
| gold-xautusdt | Bitget XAUTUSDT | XAUTUSDT | yes | yes |
| gold-xaueur | XAUUSDT / EURUSD perp | XAUUSDT (proxy) | yes | no |
| gold-xaujpy | XAUUSDT x USDJPY perp | XAUUSDT (proxy) | yes | no |
| gold-xauaud | XAUUSDT / AUDUSD perp | XAUUSDT (proxy) | only if an AUD feed answers | no |

The FX symbols tried are listed in `GoldAgent`. An AUD/USD contract on Bitget was not confirmed; without a feed the agent shows "Idle".

**Cross proxy.** XAUUSDT carries no AUD, EUR or JPY leg. A cross signal can lose or win differently from its cross, so
"Cross-agent proxy orders" is OFF by default and the cross agents then only report signals. Cross candle highs/lows are approximations.

## In-app trading (Demo and Live)
Runs inside the Auto loop whenever "Gold agents" is on (default), in both modes, independent of the department Live switches.
It follows the session rule and news blackout. Live orders use the normal route: risk guard, correlation and funding checks,
safety gate, order ledger, exchange-side TP/SL. One position per contract. An entry is skipped if price has drifted more than 0.25 ATR.

## Server scheduler
See GOLD_BREAKOUT_RETEST_SCHEDULER.md.

## Who places live Gold orders
The app Auto loop and the server scheduler are separated by `GOLD_EXECUTION_OWNER` (see [EXECUTION_POLICY.md](EXECUTION_POLICY.md)).
With `server` the scheduler is the only live executor for XAUUSDT/XAUTUSDT; the backend rejects app-originated
live Gold orders for those contracts with `409 gold_execution_owned_by_server`, and the app keeps managing exits and Demo. With `app`
(the deployed setting, see [LIVE_AUTO_TRADING.md](LIVE_AUTO_TRADING.md)) the scheduler only records signals. Independently of the owner, the backend refuses a live Gold order when the exchange already
reports an open position on that contract.

No backtest or forward record exists for this strategy.
