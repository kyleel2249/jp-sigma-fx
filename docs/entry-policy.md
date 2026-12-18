> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Entry policy: Open and Strict

The entry policy has two related but separate controls: the phone's setup-quality policy and the server's economic-calendar policy.

| Surface | Open | Strict |
| --- | --- | --- |
| Phone setup-quality checks | Selected non-mandatory quality checks may be advisory and are recorded. Mandatory Live governance still blocks. | Selected quality checks refuse the order. |
| Server economic calendar | An explicit server-side Open override may proceed when the calendar is unavailable; a known high-impact event still blocks. | Default: refuse automated entries when event risk cannot be verified. |

## Switching

| Where | How |
| --- | --- |
| Phone | Trade screen, **Entry policy** card. The choice is saved on the phone. |
| Production server | Strict is the code default; no extra Cloudflare variable is required. |
| Signal runner (GitHub Actions) | repository variable `ENTRY_POLICY=STRICT` |
| Server | Worker variable `ENTRY_POLICY=strict` |

The production deployment uses the strict code default. An explicit Open override requires an owner-controlled Worker variable or phone setting; the production default is not relaxed.

## What Open changes

The phone's Open setting can make selected setup-quality checks advisory (for example, some strategy-quality,
confirmation, agent-vote and ranking checks). Those pass-throughs are recorded by the app. Strict makes those checks
blocking.

**Open cannot bypass mandatory Live governance.** Genuine strategy failures remain in the rejection registry until explicitly released. For Live orders, the app requires the strategy not to be rejected, a passing Critic standing, the session-specific
evidence-family quorum (four directional families in New York, three in London), local out-of-sample validation,
2x cost robustness, promotion, forward evidence and an allowed regime. The backend additionally requires a sealed
holdout fingerprint, its recomputed approval metrics, Critic score of at least 80 and an owner approval row. Direct-device
fallback cannot independently verify those server-side records while Bitget egress is blocked; see the Device execution
limitations. Portfolio exposure, account integrity,
market-data freshness, session, execution and risk controls remain mandatory in both modes.

The server's separate `ENTRY_POLICY` controls what happens when the economic calendar itself is unavailable. Its code
default is Strict; an explicit server-side Open override only permits proceeding without a readable calendar. A known
high-impact release still blocks in either mode.

## Enforced in both policies

- Open-market hours (every session may trade)
- Known high-impact news events
- Fresh price, spread and slippage limits
- Entry/target geometry, risk-reference validation and liquidation distance (loss-side stop attachment remains disabled)
- Position, exposure and currency limits, duplicate orders
- Agent Off / Demo / Live switches, risk guard, safety gate

## Before using the explicit Open override with Live

- Open may relax selected non-mandatory setup-quality checks; mandatory Live Critic, holdout, promotion, cost-stress and forward-test requirements still block unapproved strategies.
- **Demo to Live mirroring is on by default.** Turn it off on the Trade screen to keep agent Demo orders in Demo.
- Loss-side stop attachment remains disabled; the existing take-profit / profit-lock TPSL configuration is unchanged.
- When the economic calendar cannot be read, the server does not block Forex entries in Open.

## Forex CFD minimum lot

Risk sizing on a small capital can give a volume below Bitget's minimum lot.

| `FX_CFD_ALLOW_MIN_LOT` | Result |
| --- | --- |
| `demo` (default) | Demo orders are raised to the minimum lot; Live orders are refused |
| `all` | Demo and Live orders are raised to the minimum lot |
| `off` | the order is refused |

A raised order risks more than `FX_CFD_RISK_PERCENT`. Margin and exposure limits still apply. A 0.01 lot of
EURUSD is about 1,100 USD of notional, above the default `FX_CFD_MAX_SYMBOL_EXPOSURE_USD` (750) and
`FX_CFD_MAX_ORDER_NOTIONAL_USD` (1000), so Live minimum-lot orders also need those two limits raised.

Open does not create a trade by itself. A strategy still has to produce a direction during an allowed session.

## Economic events are advisory (2026-12-17)

Economic-event restrictions no longer stop agents or bots from trading. The calendar, releases and headlines are still fetched, shown and given to the agents as context.

- Backend: `/api/intelligence` and the order routes report `highImpactEventNear` and `blockingEvents`; `highImpactEventBlocked` is true, and an unavailable calendar refuses entries, only under `ENTRY_POLICY=strict`. Default (`degraded`) never blocks on events. This replaces the statements above that a known high-impact event "still blocks".
- App: `EventPolicy.ENFORCED = false` (`RiskTools.kt`) disables the 30-minute news and calendar blackout in `DeptRecords`. A manual pause still holds entries. Set it to `true` to restore the blackout.
- Unchanged: market-closed, session, spread, exposure and risk checks.
