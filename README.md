# JP SIGMA FX

JP SIGMA FX is an Android trading terminal for Forex futures (Bitget USDT-margined FX perpetuals) and Forex CFDs, in both Live and Demo accounts. It is built with Kotlin and Jetpack Compose, backed by Firebase Authentication/Firestore and Cloudflare Pages Functions.

> **Automated entries are Forex-only and may execute only during the active London or New York session, in both Demo and Live.** Only currency pairs are listed and traded; a position already open on another instrument is still managed and can be closed. Bitget is the supported execution venue. Server connectivity: [docs/BITGET_CONNECTIVITY.md](docs/BITGET_CONNECTIVITY.md). Phone route: [docs/DEVICE_EXECUTION.md](docs/DEVICE_EXECUTION.md).

## Project identity

- Android application ID: `com.scalper.bot` (Kotlin namespace `com.scalper.bot`)
- Firebase project ID: `com-scalper-bot`, taken from `app/google-services.json` by both the APK build and the backend deploy
- Cloudflare Pages backend project: `jp-bots`
- Default backend URL: `https://jp-bots.pages.dev`
- D1 order-audit database: `jp-sigma-fx-ledger`

## Agent controls and monitoring

- **Agent permissions** (Trade screen): set each automated trader to Off, Demo or Live. Optionally demote an agent to Demo after a Live loss you choose; it returns after earning the same amount on Demo. Switches never block exits or your manual orders.
- **Why no trade?** (Trade screen): the checks that stopped signals in the last 24 hours.
- **Phone watchdog:** while auto-trading, the phone reports to the backend each minute. The scheduled workflow (every 15 minutes; GitHub may run it late) sends a Telegram alert after 10 minutes of silence. Needs a signed-in account, `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets.

## Current exchange support

| Capability | Status |
|---|---|
| Bitget USDT perpetual market data | Implemented |
| Bitget Live order route (USDT-Futures) | Implemented |
| Bitget Forex CFD Live order route | Implemented (`/api/orders/forex-cfd`) |
| Demo/Paper execution | Implemented; does not submit exchange orders |
| Binance execution | Not part of the current supported execution router |


## Agent skills and knowledge packs

JP Sigma FX includes a versioned library of 128 `SKILL.md` documents covering agent orchestration, trading methods, ICT/SMC, predictive research, market intelligence, execution, risk, backtesting, governance, reporting and engineering. All agent cycles load shared core instructions plus role-specific packs; the cycle report records the registry version and loaded skill IDs. The Android app packages the same skill corpus under `app/src/main/assets/skills/`. See [skills/README.md](skills/README.md), [agent assignments](skills/AGENT_ASSIGNMENTS.md) and [the machine-readable registry](skills/index.json).

Skills are advisory knowledge, except `demo-trading` and `live-trading`, which permit trading agents to place orders. They do not bypass the existing Live server approval, strategy, account, instrument, risk, session, exchange-protection or reconciliation gates.

## Trading departments

| Department | Automated instruments | Candles | Max hold | Signal inputs |
|---|---|---|---|---|
| Forex Scalping | Selected Bitget Forex CFDs | 1m with H1 context | Strategy-managed | H1 EMA trend, M1 pullback/rejection, momentum and RSI confirmation |
| Forex Day | Selected Bitget Forex CFDs | M5 with H1/H4 context | Strategy-managed | H4 directional structure, H1 close-confirmed breakout, M5 retest/rejection, event and currency-blackout filters |

**Choosing Forex pairs:** Trade > Forex lists supported Bitget Forex CFDs with separate Scalp and Day selections. The server checks the selected pair against the active CFD instrument catalogue before execution. The server retest scan is observation-only and cannot open positions.

- Several Demo positions can be open together: one per symbol per department, up to 5 scalping and 9 day trades, also limited by Demo equity and exposure ceilings. Capital per position times open positions cannot exceed the Demo balance.
- Demo owns its own assets: a separate paper wallet with refill, withdraw, optional auto refill and funding history. See [Demo wallet](docs/DEMO_WALLET.md).
- Strategy validation: costs-included history, unseen-data and market-regime tests, forward Demo results compared with expectation, and promotion only on repeatable profit. See [Strategy validation](docs/STRATEGY_VALIDATION.md).
- Automated entries are restricted to Forex instruments and the active London or New York session in both Demo and Live. The generic Bitget order endpoint rejects automated non-Forex instrument intents but accepts every agent strategy; the Forex CFD endpoint independently validates its active instrument catalogue, pair selection, session evidence, quote freshness, event calendar and risk plan. The retest scan records signals only. Sydney and Asia are observation-only: the system continues collecting market data, analysing overnight ranges/liquidity and preparing the next session, but cannot open new trades there. Existing positions continue to be managed at all times. One-hour pre-session study ranks candidates and develops the session watchlist. Signals use closed candles only.
- **Live:** Forex CFD strategies remain subject to their existing promotion and strategy-governance gates. Existing Live order protection, account exposure checks, SafetyGate and backend limits remain mandatory. Live keeps one active order per symbol and every SafetyGate and backend limit (backend default: five open positions). Live orders carry an exchange-side stop-loss and take-profit (see the exit policy below).
- Aggression, rolling CVD, depth changes and absorption are measured from Bitget trade prints and the live book when they are available, and fall back to candle-derived proxies (labelled as such) otherwise. See [Order flow engine](docs/ORDER_FLOW_ENGINE.md).
- "Full scanner" may rank the wider Bitget perpetual universe for observation and research; it cannot authorize automated non-Forex entries.

## FX break-and-retest agents

The retest agents trade in **both Demo and Live**, on Forex futures and Forex CFDs:

- **EUR/USD, GBP/USD and USD/JPY** order their Bitget FX perpetual contract when it is ticked in Pairs to trade; otherwise they order the same pair's Forex CFD.
- **EUR/GBP, EUR/JPY and every other pair in the Forex Day selection** order that pair's Bitget Forex CFD through the retest CFD engine (`FxRetestCfdEngine`). Tick **All Day** to cover every listed CFD. The engine trades only pairs you have selected: it never adds a named pair to the Day selection (`FxRetestCfdPlan.missingNamed` is informational), so tick a pair in Day for its agent to trade it.
- Each agent has its own Off / Demo / Live switch under Agent permissions. Every Forex CFD server gate still applies (pair selection, session, news, spread, margin, exposure, exchange-attached TP/SL, Live enablement flags).
- The server scan (`/api/strategy/fx-scan`) only journals signals and never places an order.

The strategy has not been validated on forex, so run a Demo session first. The CFD engine has unit tests for its pure rules but has not been exercised against Bitget. See [rules and limits](docs/FX_BREAK_RETEST.md).

## Forex desk

- **Currency strength:** ranks each currency from the daily moves of the major pairs; the Oracle agent uses the gap between a pair's two currencies.
- **Position sizer:** balance, risk % and stop in pips give position size, margin, pip value and lots.
- **Market-hours guard:** automated entries wait over the FX weekend and the 16:45-17:15 New York rollover.
- **Currency exposure guard:** positions that are long or short the same currency count as one bet.

## Trading intelligence

The shared strategy library is used by the autonomous scan-to-entry controller and agent cycles. It includes:

- **Trend and momentum:** EMA 9/21/50, SMA20, RSI14, MACD12/26/9, VWAP, Stochastic, CCI, OBV and ROC.
- **Breakout and volatility:** Donchian highs/lows, Bollinger Bands, volume SMA and true-range ATR.
- **Smart Money Concepts / ICT:** market structure, FVG, BOS/MSS, liquidity sweeps, prior-day high/low raids and reclaim/rejection.
- **Auction / Volume Profile:** estimated POC, 70% VAH/VAL, nearest HVN/LVN and POC reclaim/rejection.
- **Wyckoff / AMD:** spring, upthrust, sweep/reclaim and distribution proxies.
- **Institutional target planning:** auto entries target the nearest opposing POC/value-area/HVN/LVN or prior-day liquidity level that provides at least 1.5R; stops sit beyond the 20-bar swing with an ATR buffer. Entries are blocked if no valid target exists or structural stop distance exceeds 2%.
- **Order blocks and structure:** confirmation proxies integrated into multi-timeframe confluence.
- **Scalper bots and alpha agents:** all 16 are listed in the vote. Nyx, Vega, Cipher, Pulse, Wraith, Vector, Shade, Atlas, Lyra, Kestrel and Morpheus vote on direction. Razor, Titan and Solstice are filters (Solstice holds the independent emergency veto). Oracle and Meridian vote from live backend data (Twelve Data, plus the event calendar) and abstain without it; they can confirm or contest a chart signal but never start one. Every role is listed in [agent responsibilities](docs/AGENT_RESPONSIBILITIES.md).

**Data limitations:** Volume Profile allocates OHLCV candle volume to typical-price bins; it is not exchange trade-print footprint data. ADX, AMD, order-block and Wyckoff components are explicitly identified as proxies where the required underlying tick/order-book data is unavailable. Prior UTC-day levels are used only when at least 90% of expected bars are present; otherwise the engine labels its rolling-level fallback.

## Entry policy

Automated entries use the **Open** policy by default: strategy-quality checks are recorded but do not refuse orders.
Switch to **Strict** on the Trade screen. Where the sections below describe a strategy check as blocking, that applies in
Strict. Money and integrity limits apply in both. See [docs/entry-policy.md](docs/entry-policy.md).

## Live execution and risk controls

If Bitget refuses the server network, see [Device execution](docs/DEVICE_EXECUTION.md).

### Entry stop-loss policy

> **Current setting: stop-losses are OFF** (`STOP_LOSS_ENABLED=false` and `EntryStopPolicy.ATTACH_STOP_LOSS_AT_ENTRY=false`). Live entries carry a take-profit only. The stop-loss rules below apply only when both switches are turned back on. See [docs/NO_STOP_LOSS.md](docs/NO_STOP_LOSS.md).

- **Every Live entry carries an exchange-attached structural stop-loss and take-profit at submission.** Bitget uses `presetStopLossPrice` and `presetStopSurplusPrice`.
- The strategy supplies the structural invalidation distance as `slPercent`. The server risk engine independently calculates a risk budget (default 1% of allocated `capitalUsd`, configurable with `RISK_PER_TRADE_PERCENT`, capped at 2%) and sizes notional to the smaller of the leverage/margin ceiling and risk-budget/stop-distance. The existing maximum notional and portfolio exposure limits still apply.
- The stop price is calculated from the live exchange ticker and rounded to the venue's price precision. Invalid, zero, wrong-side or unrepresentable stops reject the entry before submission. The order response reports the accepted structural stop price and protection status.
- **Fail closed:** no valid structural stop means no live entry. If the exchange rejects the entry request (including its attached protection parameters), the backend reports failure and does not retry an unprotected order.
- **Confirmed protection:** an accepted order is not yet "protected". The app reads the position from the exchange; only a reported or newly accepted stop marks it protected. A missing stop is placed again, and after three refusals the position is closed. Unconfirmed positions older than 45 seconds suspend new entries.
- **TP1 to TP4** (configurable 1 to 5): equal parts are closed at equal steps of the target distance; the last level is the exchange take-profit. After TP1 the stop moves to net break-even, then to the previous TP. Levels other than the last are managed by the app, so they need it running; the stop-loss and final take-profit rest on the exchange.
- **The entry stop is a trailing profit stop-loss.** The one stop attached at entry ratchets behind the best price at the initial risk distance from the first favourable move, locks break-even + round-trip cost (0.12%) at 0.5R, then trails by ATR/structure from 1R. It only ever tightens and never loosens; the backend refuses any amendment that would widen it or cross the mark. The same model runs in Live (exchange amendments), Demo and every backtester/shadow book (`ProfitLockExit`).
- **Other exits:** invalidation (Gold: a closed 15m candle back inside the broken zone) and maximum holding time (Scalping 20 minutes, Day and Gold 24 hours), which closes **only a trade in profit**. A losing trade is left to its stop-loss. Both need the app running.
- Paper/Demo validation shares the same server-side risk sizing and structural stop validation, but does not submit exchange orders.

**Risk note:** an exchange-accepted stop is not a guaranteed execution price. Gaps, slippage, trigger-price selection, venue outages and liquidation mechanics can still produce losses beyond the planned stop distance. The risk budget is a sizing target, not a guarantee.


Trading, Demo and Live, is restricted to Bitget. The app uses backend-first execution with guarded direct-exchange fallback.

- The backend requires `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, and an explicit `LIVE_TRADING_UIDS` Firebase UID allowlist. Empty and wildcard (`*`) allowlists authorize nobody; the health endpoint and order route both reject wildcard access. If the allowlist is missing or unsafe, server Live orders stay disabled until explicit UIDs are configured. Automated orders remain limited to the London and New York sessions.
- Before a backend Live order, the server queries signed exchange positions and checks current exposure.
- Default backend limits: $250 order notional, five open positions, $1,000 total exposure and $500 per-symbol exposure.
- Unknown exchange positions or unverified portfolio state block the backend order.
- Generic HTTP 5xx responses and exchange timeouts are treated as ambiguous. The app must reconcile the existing client order ID rather than blindly resubmit.
- Client-side SafetyGate, order ledger, stop/target checks and exchange protection verification remain active.

These controls reduce execution and risk errors; they do not guarantee profitable trades. CI uses mocked exchange responses and does not submit real orders.

## Bitget connectivity

**Classic and Unified Trading Account keys both work from the phone.** Every signed call goes through `BitgetGateway`. When Bitget answers `40085` (a Unified Account key on a Classic endpoint), the call is translated to `/api/v3` and remembered for that key; a wrong phone clock (`40008`) is corrected from Bitget's server time. A Unified Account key needs UTA management and UTA trade permissions (read and write, never withdrawal). The Assets screen shows Bitget's refusal code with what to do about it, and any USDT sitting in the Funding or Spot wallet, which cannot margin futures until transferred.

If `/api/health` reports `bitgetEgressBlocked: true`, Bitget is refusing the Cloudflare backend and backend Live orders are refused. See [docs/BITGET_CONNECTIVITY.md](docs/BITGET_CONNECTIVITY.md). The former VPS relay was removed.

## Background trading

The app includes a foreground service, notification, wake lock, optional Wi-Fi lock and battery-optimisation guidance. Android and OEM battery policies can still stop or restrict background execution. Continuous trading while locked is not guaranteed on every device and must be validated on the target handset.

## Build and verification

### Android

Open the repository in Android Studio, sync Gradle and build the APK. CI runs Android unit tests, debug APK and minified release APK builds. Backend CI covers risk-budget sizing and exchange-attached structural SL/TP request payloads.

A release APK built with the temporary fallback key is **test-only**. It cannot update an installation signed with a different production keystore. Production distribution requires a valid persistent keystore and matching signing secrets.

### Backend and Firestore rules

```bash
cd backend
npm install
npm test
npx wrangler pages functions build ./functions --outdir ./.wrangler/pages-functions
```

Firestore emulator tests require Java 21+:

```bash
cd firebase/rules-test
npm install
npm test
```

The CI workflow performs backend tests, Pages Functions compilation, Firestore rules emulator tests, Android tests and APK builds. On main-branch deployment it applies D1 migrations and checks `/api/health` for configured Firebase auth and a ready D1 ledger.

### Deployment requirements

Configure GitHub Actions secrets/variables for the Cloudflare API token/account, Firebase project configuration, venue credentials and deployment settings. The Cloudflare token needs Pages and D1 access.

Important variables include:

- `FIREBASE_PROJECT_ID=com-scalper-bot`
- `TRADING_MODE=live` and `LIVE_TRADING_ENABLED=true` to expose Live mode
- `LIVE_TRADING_UIDS` with the Firebase UID(s) authorized to use server-held venue keys
- `MAX_ORDER_NOTIONAL_USD`, `MAX_OPEN_POSITIONS`, `MAX_TOTAL_EXPOSURE_USD`, `MAX_SYMBOL_EXPOSURE_USD`

See [deployment instructions](docs/DEPLOYMENT.md) and [execution failover rules](docs/EXECUTION_FAILOVER.md).

## Current limitations

- Exchange market-data and order routes have fixture/mock coverage, not end-to-end real-account certification.
- No guarantee is made about profitability, continuous background operation, or execution availability during exchange/network outages.
- In-app updates depend on the original release signing key. CI refuses to publish an APK signed with any other key.

See [docs/DEPARTMENT_EDGE.md](docs/DEPARTMENT_EDGE.md) for the backtester, live feed, flow filters, partial exits, alerts and server runner.

## Trade council
A rule-based council reviews every trading session and can halve or refuse automated Live orders for strategies whose evidence is poor. See [docs/TRADE_COUNCIL.md](docs/TRADE_COUNCIL.md).

## Live readiness

Trade > **Live readiness** (under the Demo/Live buttons) lists everything a department order needs and each pair's promotion status. It only reports; it changes no gate.

## Decision audit and account mode

* Only the Demo/Live buttons on the Trade screen change the account, after a confirmation. Nothing switches it automatically.
* Every session package has part 10, **Decision audit**: each evaluation (repeats counted), the agent or rule that refused it, failed conditions, no-opportunity versus technical failure, and each order's lifecycle to exchange confirmation. It is also exportable on its own. Records are kept on the phone for 30 days. The server scheduler's decisions are not part of it.

## Bot style

Each scalping bot or agent can also run a 15m day version in Demo ("Bot style" card on the Trade screen). It is off by default and keeps its own results. Its orders follow the Demo-to-Live mirror below.
## Live accounting
Bitget fill/bill import, trade ledger, equity engine and reconciliation: see [docs/LIVE_ACCOUNTING.md](docs/LIVE_ACCOUNTING.md).

## One-PDF history export
History and downloads has **Download ONE PDF** / **Share ONE PDF** for the chosen period (Yesterday, Today, 7 days, All). The single PDF has a contents list, then trade logs, trade journal, Hypothesis Ledger, desk paper journal, decision audit and every stored session report, each section starting on its own page. The ZIP and per-record downloads are unchanged.


## Strategy governance

One gate (`Governance`) sits in front of every strategy order from every bot and agent, in Demo and Live:

* **Rejected registry:** a strategy that fails the Breaker or is demoted on real results is rejected for good, on every symbol and regime. A pair that fails validation on real evidence is rejected for Live. Nothing lifts a rejection except **Release** on the Trade screen.
* **Critic check:** demoted strategies, and strategies on a losing streak the Critic has not yet diagnosed, are held.
* **Evidence-family vote:** at least two independent directional families (structure, liquidity, momentum/volume, order flow) plus the execution and risk gates. Candle-only proxies do not count. Each vote is written to the decision audit.
* **Independent agent vote:** six agents judge each strategy order from market data alone, with recorded evidence and per-agent scoring ([details](docs/AGENT_VOTING.md)).
* **Live only:** promotion for every department and pair, out-of-sample profit that survives 2x costs, a passing forward test; agent strategies need a passing Breaker on a sealed holdout.


Server-side Critic governance (order review, independent OOS and cost-stress audit, sticky rejections, stored evidence ballots): see [docs/CRITIC_GOVERNANCE.md](docs/CRITIC_GOVERNANCE.md).


## Forex-only automated execution policy

The server is the final authority for automated entries. The generic Bitget perpetual order route accepts automated entries only when the symbol is a recognized FX currency-pair contract and the request's session matches the server-resolved London/New York session, in Demo and Live. Every agent strategy is accepted, Demo and Live alike. Under the Open entry policy (the default, `ENTRY_POLICY` unset or not `strict`) the strategy's own evidence (H4/H1/M5 break-retest, H1/M1 EMA momentum) and an unreadable economic calendar are advisories and do not refuse an order; with `ENTRY_POLICY=strict` they refuse. Instrument, session, freshness, stop/target geometry, risk, margin and exposure checks always refuse. The dedicated Forex CFD route separately validates the enabled CFD instrument, user pair selection, fresh session evidence, current session, quote/spread, economic calendar, margin and exposure limits. Forex spot remains Demo-only until a production FX spot broker is integrated.

Non-Forex scanners may continue collecting data and recording research signals. They cannot create new automated positions. Existing positions remain eligible for normal risk management and exits; this policy is an entry restriction, not a liquidation command. The existing Live enablement flags, UID authorization, strategy governance, exchange protections, ledger and reconciliation controls are unchanged.


## Demo-to-Live mirror

With **Also trade LIVE** on (Trade page, Demo selected; on by default), each order an agent opens on Demo is also sent to Live with real money while Auto is on. Manual orders are never copied, and the selected account does not change.

The copy passes the Live gates: the agent's own Demo/Live switch, Forex-only London/New York weekday entry, capital capped at the configured amount, the Live risk guard, correlation and funding filters, one position per symbol, the safety gate and the server (or Device execution for department bots). A refusal leaves the Demo order in place and is logged as `[LIVE MIRROR]`. Demo and Live positions are then managed independently: closing one does not close the other.

## Closing a trade

Every open position on the Trade page has a **Close trade** button. A Demo position is booked at the pair's price at that
moment. A Live position asks for confirmation, reads the size Bitget currently holds and sends one reduce-only market close
on the account that opened it. It stays on the page until Bitget stops reporting it. Demo and Live copies of a trade are
closed separately.

## Take-profit and stop (TP/SL)

Every open position has a take-profit and, once the price allows, a stop, **both on the net-profit side**: past the entry
by more than the estimated round-trip cost (above for a long, below for a short). Until the price has moved that far there
is no stop and the trade can still lose. The automatic stop arms at +0.33%, starts at +0.23% and follows half the move.
**TP/SL** on a position sets your own prices. Demo levels are checked while Auto is on. Live levels are placed and moved
by the app while it runs, then held by Bitget. The loss-side stop-loss switch (`STOP_LOSS_ENABLED`) is unchanged.

### Device execution safety boundary

The Android direct-exchange route is a separate execution path and cannot rely on Pages Functions validation. Before any autonomous Live order is routed to the device, `ForexAutoTradePolicy` independently rejects non-Forex symbols and any session other than the active London or New York session. Manual orders (which have no strategy identifier) are not changed by this automated-entry guard. The production health endpoint reports `automatedInstrumentPolicy=forex_only`, `nonForexAutoEntriesEnabled=false`, and `goldAutoExecute=false`; the deployment workflow requires these values before passing runtime verification.


## Strategy evidence and idea audit

Backtest verdicts distinguish insufficient samples, technical/data uncertainty, genuine strategy failure and promising candidates. Thin-sample candidates can enter provisional Demo forward testing but are never Live-approved by that path. The weekend report explains each disposition and the owner-only `GET /api/strategy/ideas` endpoint returns scheduler discards plus Critic strategy rejections. See [strategy evidence and idea audit](docs/STRATEGY_EVIDENCE.md).
