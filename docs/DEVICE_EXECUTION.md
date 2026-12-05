# Device execution

## Why
Bitget answers the Cloudflare backend with `403 {"cloudflare":"block"}`, so the server cannot trade. Device execution sends
Live orders from the Android app straight to Bitget instead. No relay or extra server is needed.

## Turn it on
1. Save the Bitget API key, secret and passphrase in the app (Assets > API vault). Enable futures read and trade; keep withdrawals off.
2. If the key has an IP allowlist, a phone's changing address will be refused.
3. In the status bar, next to "Device execution is off", tap **Turn on** and confirm.
4. Start Auto and allow the app to run in the background (exclude it from battery optimisation).

## When it applies
All of: switched on, Bitget keys saved, and `/api/health` reports `bitgetEgressBlocked: true`. Otherwise the previous
routing is unchanged, including the block on agent orders when the backend is merely unreachable.

## What still applies, and what does not
Applies: the XAUT/SOL/SOPH universe, session and strategy approval, safety gate, risk guard, order ledger, exchange-attached
stop-loss and take-profit, reconciliation, and per-trade sizing (1% of capital at the stop, as on the server).
Does not: server-side validation, the backend's live UID allowlist, its exchange-wide portfolio exposure check (the app
counts only positions in its own ledger), and the server-side Gold scheduler and department runner.

Because size is limited by risk, small capital can fall below Bitget's minimum order and be rejected.

The relay in [BITGET_RELAY.md](BITGET_RELAY.md) remains an optional alternative.
