# Device execution

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

## Why
Bitget answers the Cloudflare backend with `403 {"cloudflare":"block"}`, so the server cannot trade. Device execution sends
Live orders from the Android app straight to Bitget instead. No VPS, relay or extra server is needed.

## Turn it on
1. Save the Bitget API key, secret and passphrase in the app (Assets > API vault). Enable futures read and trade; keep withdrawals off.
2. If the key has an IP allowlist, a phone's changing address will be refused.
3. In the status bar, next to "Device execution is off", tap **Turn on** and confirm.
4. Start Auto (in Live, the app offers to turn Device execution on at that moment) and allow the app to run in the background (exclude it from battery optimisation).

## When it applies
All of: switched on, Bitget keys saved, and `/api/health` reports `bitgetEgressBlocked: true`. Otherwise the previous
routing is unchanged, including the block on agent orders when the backend is merely unreachable.

The block is not consistent between requests. If the backend answers `bitget_egress_blocked` to an order while health had
not shown a block, the same order (same client order id) is sent from the phone.

## Department bot orders
Scalping and Day-trading department signals exist only in the app and the server cannot validate them. With Device
execution on, Bitget keys saved and the server reachable with Live switched on, they are sent from the phone, blocked or
not. Each needs a signal from the last 30 seconds that matches the bot, side and current session.

## Server preflight for automated orders

For non-department automated strategies, the app still sends the order intent to the backend even when health reports
Bitget egress blocked. The backend checks the Live UID, strategy approval row, sealed holdout, Critic score, rejection
registry, evidence-family quorum, session policy, event window and portfolio policy before it attempts Bitget. The phone
may send the order directly only when that approved backend request explicitly returns `bitget_egress_blocked`.
If the backend itself is offline or the request is refused by governance, the automated order remains blocked.
Department signals remain app-owned and use the separate local governance path while the backend is reachable and Live.

## Account and position policy

The app does not impose minimum account capital, fixed order-notional ceilings, total/per-symbol exposure ceilings,
maximum open-position counts, duplicate-position blocks, or an application margin-level buffer. Multiple entries on
the same instrument are permitted when the strategy issues distinct valid orders. Order-ledger idempotency and
reconciliation still prevent accidental resubmission of the same client order.

Bitget remains authoritative for actual available margin, contract leverage, minimum/maximum quantity, quantity step,
minimum notional, contract trading status, and any exchange-side account restrictions.

## What still applies, and what does not
Applies: the selected forex pair universe, session and strategy or department-signal approval, execution-integrity checks,
exchange contract quantity/notional rules, actual available margin, order ledger,
exchange-attached take-profit, and reconciliation. Position size is based on requested notional and valid exchange lot increments;
there is no per-trade risk budget or stop-distance sizing.
Does not: the backend's order endpoint, D1 approval journal or server-side Critic checks for app-owned department signals. Direct-device execution remains a separate fallback with a narrower set of server-side checks, but it does not bypass Live UID authorization. Department orders and health-detected egress fallback require `liveUserAuthorized=true` from the `/api/health` probe. If an order response itself reports `bitget_egress_blocked`, the backend has already passed that request's UID authorization before returning the refusal, so that same order may use the direct fallback. Keep the Bitget API key trade-only (withdrawals off). The server-side scheduler does not submit the direct-device order.

