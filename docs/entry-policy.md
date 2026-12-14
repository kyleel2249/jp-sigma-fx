# Entry policy: Open and Strict

The entry policy controls whether an unavailable economic calendar may be treated as non-blocking. Strategy promotion, Critic, evidence-family, session, risk and execution requirements are enforced separately for Live orders.

| Policy | A failed quality check |
| --- | --- |
| **Open** (explicit opt-in) | is counted and shown, and the entry continues |
| **Strict** (default) | refuses the entry |

## Switching

| Where | How |
| --- | --- |
| Phone | Trade screen, **Entry policy** card. The choice is saved on the phone. |
| Production server | `ENTRY_POLICY=strict` in `backend/wrangler.toml`; strict is also the code default. |
| Signal runner (GitHub Actions) | repository variable `ENTRY_POLICY=STRICT` |
| Server | Worker variable `ENTRY_POLICY=strict` |

The Workers Free plan allows 64 variables and secrets, and the project is at that limit. Adding a server
variable means removing another one first.

## Relaxed in Open (explicit owner override)

Testing gates and Breaker results (strategies pass as provisional), permanent hypothesis and pair rejections,
demotion, session confirmations, AMD waits, order-book quality and imbalance, multi-timeframe agreement, candle
intelligence, regime and funding checks, council thresholds and unanimity, the agent vote, and order governance
for Demo orders.

## Enforced in both policies

- Trading sessions (London and New York), Asia observation only
- Known high-impact news events
- Fresh price, spread and slippage limits
- Stop and target geometry, liquidation distance
- Position, exposure and currency limits, duplicate orders
- Agent Off / Demo / Live switches, risk guard, safety gate

## Before using Open with Live

- A strategy that has not passed its tests can place orders with real money.
- **Demo to Live mirroring is on by default.** Turn it off on the Trade screen to keep agent Demo orders in Demo.
- Forex CFD positions are opened without a stop-loss.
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
