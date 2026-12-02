# Scalper Bot Android Project (Jetpack Compose)

This archive contains the complete, compilable Android Studio project files developed across our conversation for the multi-market trading scalper bot (**Home**, **Market**, **Trade**, and **Assets** tabs) targeting **Bitget**, **Bybit**, and **MT5**.

## Included Components
- **Gradle & Manifest Setup (`app/build.gradle.kts`, `app/src/main/AndroidManifest.xml`)**: Required dependencies and foreground/internet permissions for compiling an APK.
- **Theme (`app/src/main/java/com/scalper/bot/ui/theme/Theme.kt`)**: Dark trading terminal color palette (`#0D0E10` background, `#1A1B1E` cards, `#00C087` bullish cyan/green, `#F6465D` bearish crimson).
- **Strategy & Quantitative Engine (`app/src/main/java/com/scalper/bot/engine/StrategyModels.kt`, `QuantitativeEngine.kt`)**:
  - 4 Engines (`Liquidity + FVG`, `Smart Money Concepts`, `GainzAlgo V2`, `GainzAlgo V2 Alpha`, `Liquidity Market Intelligence`).
  - 28 Strategy & Indicator modules (SMC structure, FVG, Liquidity Sweep, BOS, CHoCH, MSS, Order Blocks, FVG + Liquidity Confluence, MTF Confluence, SMT Divergence, Momentum, RVOL, Order-Book Imbalance, Funding-Rate, Cross-Exchange Pressure, VWAP, EMA 20/50, Bollinger Bands, RSI, StochRSI, MACD, OBV, ATR, Support/Resistance, Two-Point Trendline, Rolling 24h High/Low, Session High/Low Forecast, Correlated-Market Analysis).
- **Specialized Scalper Bots & Alpha Agents (`SpecializedBots.kt`, `SpecializedBotEngine.kt`, `AgentSquadModels.kt`, `AlphaAgentEngine.kt`)**:
  - **First Squad**: Nyx, Vega, Cipher, Razor, Pulse, Wraith, Vector, Shade.
  - **Second Squad**: Atlas, Lyra, Kestrel, Morpheus, Oracle, Titan, Solstice, Meridian.
- **Autonomous Trade Engine (`AutonomousTradeEngine.kt`)**:
  - Automatically skips Saturdays and Sundays for autonomous execution.
  - Scans markets for favorable conditions and picks **one pair at random** at a time.
  - Supports selectable capital starting from **$1.00** with capital protection guardrails.
- **Screens & Navigation (`MainActivity.kt`, `HomeScreen.kt`, `MarketScreen.kt`, `BotSquadSection.kt`, `AlphaAgentSquadSection.kt`, `TradeScreen.kt`, `AssetsScreen.kt`)**:
  - **Home**: Total asset value toggle, 2x2 ticker grid, active scalping watchlist.
  - **Market**: Live candlestick chart with indicator overlays, SMC/FVG zones, GainzAlgo signals, multi-pane oscillators, and 28-module matrix sheet.
  - **Trade**: Autonomous one-pair-at-a-time execution terminal, `$1+` capital selector, order book depth, positions/bots/logs tabs.
  - **Assets**: Multi-venue balances (Bitget, Bybit, MT5), quick actions (`Add funds`, `Withdraw`, `Transfer`), balance visibility toggle, safety cards, and API vault sheet.

## How to Build the APK
1. Open this folder in **Android Studio** (or place the files into a new **Empty Activity (Jetpack Compose)** project with package `com.scalper.bot`).
2. Sync Gradle dependencies.
3. Click **Build > Build Bundle(s) / APK(s) > Build APK(s)** to generate the installable APK.


## Status — what is verified and what is not
This table states what the repository itself shows. Test results are not recorded here: read the real outcome in the Actions tab.

| Area | Status |
|---|---|
| Backend unit tests (`cd backend && npm test`) | Run by the `backend` CI job on every push and pull request |
| Android compile, unit tests, debug and release APK build | Run by the `android` CI job |
| Firestore rules | Emulator tests in `firebase/rules-test`; they run in CI once the `firestore-rules` job from `docs/ci-proposed.yml` is added to the workflow |
| Live market data from Bybit/Bitget | Implemented; normalisers tested against hand-written fixtures, **not against live endpoints** |
| Live order placement (Bybit and Bitget) | Implemented with exchange contract checks and explicit leverage; tested with **mocked** exchange responses only, **never against a real exchange**. Needs an explicit Live request and both server flags; by default any signed-in user may place Live orders, and `LIVE_TRADING_UIDS` can restrict this — see `docs/DEPLOYMENT.md` |
| MT5 live execution | **Not implemented** in this repository (the vault can store MT5 credentials only) |
| Market data without a reachable backend | The app falls back to the public Bybit/Bitget endpoints directly, so Demo and Live both read live prices, candles and depth; Demo orders never reach an exchange. The default backend is `https://jp-bots.pages.dev` (override with `-PBACKEND_BASE_URL`) |
| Market chart indicators | Computed on-device from real klines (`LiveCandleAnalyzer`); unit-tested on synthetic series, not validated against a charting platform |
