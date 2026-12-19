# Live auto-trading is commanded from the phone

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

Live auto entries are placed only by the Android app while its **Auto** switch is on and **Live** is selected.

| Component | Places Live entries? |
|---|---|
| App Auto loop (agent, Gold and department bots) | Yes, while Auto is on in Live |
| Server scheduler | Does not place a simulated or forward order; exchange entries are Live-only |
| Server department runner | No: it journals signals, alerts and tightens stops |
| Telegram remote control | No: it can stop or pause, and lift a pause, but cannot start |

- Selecting Live while Auto is running switches Auto off. Switch it on again to start Live.
- Switching Auto off stops new entries. Open positions keep their exchange-side stop-loss and take-profit, and the
  server guardian may still tighten a stop.
- Auto does not resume after process death; the user must explicitly start it again.

## Before an order can be sent
Switching Auto on in Live writes `[LIVE CHECK]` lines to the log naming anything in the way.

1. A weekday (UTC) with the FX market open, in any session.
2. Bitget keys saved in the app (Assets > API vault).
3. Device execution on (offered when Auto is switched on). See [DEVICE_EXECUTION.md](DEVICE_EXECUTION.md).
4. Fresh Bitget GBPUSDUSDT USDT-FUTURES candles. Bitget is the only market-data source: there is no third-party price key
   to configure, and no other provider can stand in for it. If Bitget is unreachable or stale the cycle reports
   `data_unavailable` and abstains. See [MARKET_DATA_PROVIDERS.md](MARKET_DATA_PROVIDERS.md).
5. A signal that passes the strategy, session, risk and exposure checks. Switching Auto on does not force a trade.
