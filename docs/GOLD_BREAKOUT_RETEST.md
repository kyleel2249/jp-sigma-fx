# Gold Breakout / Retest Agents

Five agent identities are configured: XAUUSD, XAUTUSDT, XAUAUD, XAUEUR and XAUJPY.
The signal engine is shared, deterministic and requires completed candles only.

## Rules
- 15m execution structure: impulse, consolidation zone, close beyond zone, return/retest, rejection.
- 1h filter: EMA 50/200 alignment and price on the matching side of EMA 50.
- Breakout: candle close must clear the zone plus ATR buffer; a wick alone is ignored.
- Retest: maximum penetration into the original range is configurable (default 35%).
- Confirmation: directional close outside the broken boundary plus rejection wick/body ratio.
- Stops are structural with ATR buffer; targets enforce at least 1.5R.

## Current venue limitations
The existing market adapter obtains Bitget USDT-Futures data only. The endpoint therefore
allows XAUTUSDT analysis and returns a clear 422 for XAUUSD, XAUAUD, XAUEUR and XAUJPY.
Those symbols need a verified broker/data adapter and matching contract metadata. No symbol
is force-added to the exchange router. The strategy endpoint is signal-only and never places
orders. Real orders must pass the existing Firebase authorization, explicit Live mode,
contract validation, position reconciliation, risk limits and idempotency logic.

## API
POST /api/strategy/gold-signal
{ "symbol": "XAUTUSDT", "state": { "phase": "WAIT_RETEST", ... } }

Persist returned `state` per agent/symbol between scans. On BUY/SELL, consume the state
and submit an order only through the pre-existing authenticated execution flow after the
broker symbol is independently validated. This commit does not switch Live mode on or
change any environment secrets.
