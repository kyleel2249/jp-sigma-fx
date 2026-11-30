# MetaTrader 5 connection

```
Android app ──HTTPS──> Cloudflare Worker ──signed HTTPS──> tunnel ──> MT5 bridge ──> MT5 terminal ──> your broker
              (Firebase sign-in)   (risk engine, D1)                    (Windows PC or VPS, 127.0.0.1)
```

MetaTrader 5 has no cloud API for retail accounts. The official `MetaTrader5` Python package only talks to a terminal on the same **Windows** machine, so that machine (a PC left on, or a Windows VPS) must be running for the chart, orders and auto-trader to work.

## What you get
- Live MT5 candles, bid and ask on the app's chart (polled every 2 s; 10 s when no new ticks).
- Positions drawn on the chart. Drag SL (tighten only) or TP.
- Market orders with required stop and target, sized from your risk limits.
- Orders appear in the MT5 terminal and on its own chart, with SL/TP lines (comment `jps…`, magic `22492026`).
- Auto-trader: trend, momentum, volatility and scalping agents on closed candles of up to 5 symbols, once a minute. Off by default.

## Setup

### 1. Broker and terminal (Windows)
1. Install your broker's MetaTrader 5 terminal and Python 3.10+ (64-bit).
2. Log in to a **demo** account.
3. Turn on **Algo Trading** (toolbar). In *Tools → Options → Expert Advisors*, make sure "Disable automated trading via external Python API" is **not** ticked.

### 2. Bridge
1. Copy the `services/mt5-bridge` folder to that machine and run `start_bridge.bat` once; it creates `.env`.
2. Create a secret: `py -3 -c "import secrets;print(secrets.token_urlsafe(48))"`.
3. In `.env` set `MT5_BRIDGE_SECRET`. Optionally set `MT5_LOGIN`, `MT5_PASSWORD`, `MT5_SERVER` (blank = account already logged in), and `MT5_SERVER_UTC_OFFSET_MINUTES` (recommended; check your broker's server time, and update it when daylight saving changes).
4. Run `start_bridge.bat` again. It should log `Connected: DEMO account on <server>`.

### 3. HTTPS tunnel
The bridge listens only on `127.0.0.1:8765`. Never port-forward it. Use a tunnel, for example Cloudflare Tunnel:

```bat
cloudflared tunnel login
cloudflared tunnel create jps-mt5
cloudflared tunnel route dns jps-mt5 mt5.yourdomain.com
cloudflared tunnel run --url http://127.0.0.1:8765 jps-mt5
```

A named tunnel needs a domain on Cloudflare. `cloudflared tunnel --url http://127.0.0.1:8765` gives a temporary `trycloudflare.com` address for testing; it changes on each start.

### 4. Worker and app
1. Deploy the Worker (the deploy workflow applies migration `0008_mt5.sql`).
2. `LIVE_TRADING_UID` must be your Firebase UID.
3. Either add GitHub secrets `MT5_BRIDGE_URL` and `MT5_BRIDGE_SECRET` before deploying, or enter them in the app: **Safety → API keys → MetaTrader 5** (needs `SECRETS_ENCRYPTION_KEY`; sign in again within 10 minutes first).
4. Build the new APK. Open **Markets → MetaTrader 5**, search your broker's symbol (names vary, e.g. `XAUUSD.m`).
5. To trade, turn on the global switch on the Trade tab.

## Safety rules
| Rule | Worker | Bridge |
|---|---|---|
| Orders, closes and changes only on broker **demo** accounts | ✓ | ✓ |
| Owner only / signed requests, 30 s window, no replay | owner | signature |
| Stop-loss required; stops can only be tightened | ✓ | ✓ |
| Global switch, emergency stop, daily loss, drawdown, exposure, per-trade risk, 4-loss lockout, 15 bps spread cap, 45 s stale data | ✓ | |
| Max lots, max risk %, max positions, one position per symbol | ✓ (one per symbol) | ✓ |
| Idempotent orders; uncertain outcome is never re-sent | ✓ | ✓ |

- Emergency stop blocks new entries. It does not close positions; SL/TP stay at the broker, and close/tighten still work.
- **Unresolved order:** if the reply is lost, the order shows `UNKNOWN` and new orders are blocked. Check the terminal, tap *Reconcile*; only if there is no position or deal, tap *It never executed*.
- Real-money trading is deliberately locked, in line with `LIVE_TRADING.md` and `RELEASE_GATES.md`.

## Limits and costs
- Open MT5 chart = about 1,800 Worker requests per hour. The Workers Free plan allows 100,000 per day.
- The order-flow agent needs exchange depth and trade data, so it does not run on MT5. Backtesting uses exchange candles only.
- Agent thresholds were written for crypto exchange ticks. On MT5 candles, especially FX, expect different signal frequency; test on demo before relying on them.
- Spreads above 15 bps (some exotics and CFDs) are refused.

## Troubleshooting
| Message | Fix |
|---|---|
| `MT5_BRIDGE_UNREACHABLE` | Start the terminal, bridge and tunnel; check the URL |
| `MT5_BRIDGE_AUTH_FAILED` | Secrets differ, or the Windows clock is off by more than 30 s |
| `ALGO_TRADING_DISABLED` | Enable Algo Trading |
| `STALE_MARKET_DATA` | Market closed, or set `MT5_SERVER_UTC_OFFSET_MINUTES` |
| `REAL_ACCOUNT_LOCKED` | Log in to a demo account |
