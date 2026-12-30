# FX and Gold strategy catalog

Generated from `backend/functions/_lib/forex-strategy-catalog.js`; do not edit by hand. Run
`node backend/scripts/generate-strategy-catalog-doc.mjs` after changing the catalog.

79 strategies: 19 implemented, 1 with only a building block, 59 not implemented.
The list covers the strategy families traders commonly use; it cannot be exhaustive, because variants are endless.
A strategy is marked implemented only when the files named for it exist in this repository. Implemented does not mean
validated or approved to trade: see `docs/STRATEGY_VALIDATION.md` and the weekend ranking for that.

## Trend following

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| EMA stack trend | Trade in the direction of stacked fast, medium and slow EMAs with price on the trend side. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/StrategyIndicatorLibrary.kt` |
| Moving-average crossover | Enter when a fast average crosses a slow one; exit on the reverse cross. | Not implemented |  |
| EMA pullback | Buy or sell a pullback to a rising or falling EMA inside an established trend. | Not implemented |  |
| MACD signal-line trend | Trade MACD line and signal crosses in the direction of the higher-timeframe trend. | Not implemented |  |
| ADX trend filter | Only trade trends when ADX shows strength; stand aside when it is low. | Not implemented |  |
| Ichimoku cloud | Trade cloud breaks and Tenkan/Kijun crosses with the cloud as support or resistance. | Not implemented |  |
| Supertrend | Follow an ATR-based trailing band that flips with the trend. | Not implemented |  |
| Parabolic SAR | Trail a stop-and-reverse dot sequence behind price. | Not implemented |  |
| Trendline and channel trading | Trade bounces off, and breaks of, drawn trendlines and channels. | Not implemented |  |
| Heikin-Ashi trend | Ride a trend while smoothed candles keep the same colour without opposing wicks. | Not implemented |  |

## Breakout and momentum

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Range breakout | Trade a close beyond a defined consolidation range. | Not implemented |  |
| Donchian channel breakout (Turtle) | Enter on a close beyond the prior N-bar high or low, with volume confirmation. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/StrategyIndicatorLibrary.kt` |
| Opening range breakout | Trade the break of the first minutes or hour of a session. | Not implemented |  |
| Bollinger/Keltner squeeze | Enter when compressed volatility expands in one direction. | Not implemented |  |
| Break and retest | Wait for a close beyond a zone, then enter on a rejection at the retest; wick breaks and deep returns are filtered out. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/BreakRetestStrategy.kt`<br>`app/src/main/java/com/scalper/bot/trading/FxBreakoutRetest.kt`<br>`backend/functions/_lib/fx-break-retest.js` |
| H4/H1/M5 break and retest | Higher-timeframe bias, H1 closed breakout, then an M5 retest with rejection. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/ForexMultiTimeframeBreakRetest.kt`<br>`backend/functions/api/orders/forex-cfd.js` |
| Gold H4/H1/M5 break and retest | Gold H4 trend, H1 close-confirmed breakout, then an M5 retest and directional rejection. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/GoldStrategy.kt`<br>`app/src/main/java/com/scalper/bot/agents/GoldAgentCycleRunner.kt` |
| MACD histogram and RSI regime momentum | Vote with momentum when the MACD histogram and RSI regime agree. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/StrategyIndicatorLibrary.kt` |
| Rate-of-change momentum | Trade the strongest recent price change in its own direction. roc() exists as an indicator only. | Building block exists, no strategy built on it | `app/src/main/java/com/scalper/bot/strategy/Indicators.kt` |
| Inside bar and NR4/NR7 | Trade the break of an unusually narrow bar or an inside bar. | Not implemented |  |
| Flags, pennants, triangles and wedges | Trade the continuation break of a tight consolidation after an impulse. | Not implemented |  |
| News straddle | Bracket price before a data release and trade whichever side breaks. | Not implemented |  |

## Mean reversion and range

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Range mean reversion | Fade stretches away from the mean, only while the market is ranging. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/StrategyIndicatorLibrary.kt` |
| RSI or stochastic extremes | Fade overbought and oversold readings in a range. | Not implemented |  |
| Bollinger band reversion | Fade closes outside the bands back toward the mean. | Not implemented |  |
| VWAP reversion | Fade intraday stretches away from VWAP. | Not implemented |  |
| VWAP directional bias | Use price versus VWAP as an intraday bias, not a standalone entry. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/StrategyIndicatorLibrary.kt` |
| Support and resistance bounce | Trade rejections at horizontal levels. | Not implemented |  |
| Pivot points | Trade reactions at daily or weekly pivot levels. | Not implemented |  |
| Fibonacci retracement | Enter pullbacks at 38.2, 50 or 61.8 percent of the last swing. | Not implemented |  |
| Swing lines (Magic Lines) | Four 1h swing lines say who is in control: buy at the lower lines, sell at the upper lines, stand aside in the middle. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/MagicLinesStrategy.kt` |

## Price action and candlesticks

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Pin bar | Trade long-wick rejection candles at meaningful levels. | Not implemented |  |
| Engulfing pattern | Trade a candle that fully engulfs the prior one at a level. | Not implemented |  |
| Morning/evening star and doji | Trade multi-candle reversal formations. | Not implemented |  |
| Supply and demand zones | Trade the first return to a strong departure zone. | Not implemented |  |
| Double top and bottom | Trade the neckline break of a twin-extreme reversal. | Not implemented |  |
| Head and shoulders | Trade the neckline break of a three-peak reversal. | Not implemented |  |

## Smart money, auction and Wyckoff

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Liquidity sweep (ICT raid) | Trade through an extreme, then a close back through it. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/AuctionMarketStrategyEngine.kt` |
| Wyckoff spring and upthrust (proxy) | Range penetration, close back inside, wick and relative volume. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/AuctionMarketStrategyEngine.kt` |
| Value-area / low-volume-node rejection | A rejection candle at the edge of a volume-profile area (volume is estimated from OHLCV). | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/AuctionMarketStrategyEngine.kt` |
| Session accumulation-manipulation-distribution | Session-aware AMD model using local exchange-centre time zones. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/SessionOrderFlowIntelligence.kt` |
| Order blocks and fair value gaps | Trade the return to the last opposing candle or an imbalance gap. | Not implemented |  |
| Break of structure and change of character | Trade structural shifts after a sweep. | Not implemented |  |
| Premium and discount arrays | Buy in the discount half and sell in the premium half of a range. | Not implemented |  |
| Wyckoff accumulation and distribution schematics | Trade the full phase sequence, not just the spring or upthrust. | Not implemented |  |

## Pattern and wave theory

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Elliott wave | Count impulse and corrective waves and trade wave three and five. | Not implemented |  |
| Harmonic patterns (Gartley, Bat, Butterfly, Crab) | Trade Fibonacci-ratio reversal structures. | Not implemented |  |
| Gann methods | Trade angle and time-square relationships. | Not implemented |  |

## Session and time based

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Asia-London-New York session cycle | What London does to the Asia range sets the expected New York direction. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/SessionCycleStrategy.kt` |
| London breakout | Trade the break of the Asian range at the London open. | Not implemented |  |
| Asian range fade | Fade the quiet Asian range edges. | Not implemented |  |
| New York open and overlap | Trade the London/New York overlap volatility. | Not implemented |  |

## Scalping

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| M1 EMA momentum scalp | H1 bias, then an M1 pullback with momentum and RSI confirmation. | Implemented in this repository | `backend/functions/api/orders/forex-cfd.js` |
| Gold M5/M1 EMA momentum scalp | Gold M5 EMA20/EMA50 trend, then an M1 EMA9/EMA21 pullback and directional momentum close. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/GoldStrategy.kt`<br>`app/src/main/java/com/scalper/bot/agents/GoldAgentCycleRunner.kt` |
| Spread and liquidity-rebate scalp | Capture the spread with passive quotes. | Not implemented |  |
| News scalp | Trade the first impulse after a release. | Not implemented |  |

## Order flow

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Order-book imbalance confirmation | A strong opposite-side book vetoes a trade; a neutral book creates no direction. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/SessionOrderFlowIntelligence.kt` |
| Footprint and cumulative delta | Trade absorption and delta divergence from executed volume. | Not implemented |  |

## Macro and fundamental

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Carry trade | Hold the higher-yielding currency against the lower-yielding one. | Not implemented |  |
| Central-bank policy divergence | Trade the currency whose rate path is expected to diverge. | Not implemented |  |
| Economic data trading | Trade surprises in CPI, jobs and growth releases. | Not implemented |  |
| COT positioning | Trade extremes in futures positioning. | Not implemented |  |
| Risk-on / risk-off | Trade currencies by their sensitivity to global risk appetite. | Not implemented |  |
| Intermarket analysis | Use the dollar index, yields, gold and oil as leading signals. | Not implemented |  |
| Purchasing-power value | Trade long-run deviations from fair value. | Not implemented |  |

## Quantitative and systematic

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Time-series currency momentum | Go long or short each pair by its own past return. | Not implemented |  |
| Cross-sectional currency momentum | Long the strongest currencies, short the weakest. | Not implemented |  |
| Pairs and statistical arbitrage | Trade the spread of cointegrated pairs. | Not implemented |  |
| Triangular arbitrage | Exploit inconsistent cross rates. | Not implemented |  |
| Volatility targeting | Scale position size to recent volatility. | Not implemented |  |
| Sentiment and retail-positioning contrarian | Fade crowded retail positioning. | Not implemented |  |
| Machine-learning models | Learn entries from features instead of fixed rules. | Not implemented |  |
| Options strategies | Straddles, strangles and risk reversals on currency options. | Not implemented |  |

## Position management overlays

| Strategy | What it does | Status | Where |
| --- | --- | --- | --- |
| Multi-timeframe confirmation | Require agreement between a higher-timeframe bias and the entry timeframe. | Implemented in this repository | `app/src/main/java/com/scalper/bot/trading/ForexMultiTimeframeBreakRetest.kt` |
| Trailing stops and partial take-profits | Lock in profit behind price and scale out at several targets. | Implemented in this repository | `docs/INTELLIGENT_TRAILING_STOP.md` |
| Pyramiding and scaling in | Add to winners as the trade proves itself. | Not implemented |  |
| Grid trading | Place orders at fixed intervals around price. High risk in a trend. | Not implemented |  |
| Martingale / anti-martingale | Raise size after losses (martingale, can ruin an account) or after wins (anti-martingale). | Not implemented |  |
| Correlation hedging | Offset exposure with a correlated or inverse pair. | Not implemented |  |
