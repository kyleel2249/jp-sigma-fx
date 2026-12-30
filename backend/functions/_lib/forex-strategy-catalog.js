// Catalog of FX and Gold trading strategies and how each one stands in THIS repository.
// The status is checked by tests: an "implemented" entry must point at files that exist, so the catalog cannot claim
// more than the code delivers. It describes strategies; it never places or authorises an order.

export const FAMILIES = {
  trend: 'Trend following',
  breakout: 'Breakout and momentum',
  mean_reversion: 'Mean reversion and range',
  price_action: 'Price action and candlesticks',
  smart_money: 'Smart money, auction and Wyckoff',
  pattern: 'Pattern and wave theory',
  session: 'Session and time based',
  scalping: 'Scalping',
  order_flow: 'Order flow',
  macro: 'Macro and fundamental',
  quantitative: 'Quantitative and systematic',
  risk_management: 'Position management overlays',
};

export const STATUSES = {
  implemented: 'Implemented in this repository',
  indicator_only: 'Building block exists, no strategy built on it',
  not_implemented: 'Not implemented',
};

const LIB = 'app/src/main/java/com/scalper/bot/trading/StrategyIndicatorLibrary.kt';
const T = 'app/src/main/java/com/scalper/bot/trading/';

const s = (id, family, name, summary, where = [], status = where.length ? 'implemented' : 'not_implemented', note = '') =>
  Object.freeze({ id, family, name, summary, status, where: Object.freeze([...where]), note });

export const STRATEGIES = Object.freeze([
  // Trend
  s('ema-stack-trend', 'trend', 'EMA stack trend', 'Trade in the direction of stacked fast, medium and slow EMAs with price on the trend side.', [LIB]),
  s('ma-crossover', 'trend', 'Moving-average crossover', 'Enter when a fast average crosses a slow one; exit on the reverse cross.'),
  s('ema-pullback', 'trend', 'EMA pullback', 'Buy or sell a pullback to a rising or falling EMA inside an established trend.'),
  s('macd-trend', 'trend', 'MACD signal-line trend', 'Trade MACD line and signal crosses in the direction of the higher-timeframe trend.'),
  s('adx-trend', 'trend', 'ADX trend filter', 'Only trade trends when ADX shows strength; stand aside when it is low.'),
  s('ichimoku', 'trend', 'Ichimoku cloud', 'Trade cloud breaks and Tenkan/Kijun crosses with the cloud as support or resistance.'),
  s('supertrend', 'trend', 'Supertrend', 'Follow an ATR-based trailing band that flips with the trend.'),
  s('parabolic-sar', 'trend', 'Parabolic SAR', 'Trail a stop-and-reverse dot sequence behind price.'),
  s('trendline-channel', 'trend', 'Trendline and channel trading', 'Trade bounces off, and breaks of, drawn trendlines and channels.'),
  s('heikin-ashi-trend', 'trend', 'Heikin-Ashi trend', 'Ride a trend while smoothed candles keep the same colour without opposing wicks.'),
  // Breakout and momentum
  s('range-breakout', 'breakout', 'Range breakout', 'Trade a close beyond a defined consolidation range.'),
  s('donchian-breakout', 'breakout', 'Donchian channel breakout (Turtle)', 'Enter on a close beyond the prior N-bar high or low, with volume confirmation.', [LIB]),
  s('opening-range-breakout', 'breakout', 'Opening range breakout', 'Trade the break of the first minutes or hour of a session.'),
  s('volatility-squeeze', 'breakout', 'Bollinger/Keltner squeeze', 'Enter when compressed volatility expands in one direction.'),
  s('break-and-retest', 'breakout', 'Break and retest', 'Wait for a close beyond a zone, then enter on a rejection at the retest; wick breaks and deep returns are filtered out.',
    [T + 'BreakRetestStrategy.kt', T + 'FxBreakoutRetest.kt', 'backend/functions/_lib/fx-break-retest.js']),
  s('mtf-break-retest', 'breakout', 'H4/H1/M5 break and retest', 'Higher-timeframe bias, H1 closed breakout, then an M5 retest with rejection.',
    [T + 'ForexMultiTimeframeBreakRetest.kt', 'backend/functions/api/orders/forex-cfd.js']),
  s('gold-mtf-break-retest', 'breakout', 'Gold H4/H1/M5 break and retest', 'Gold H4 trend, H1 close-confirmed breakout, then an M5 retest and directional rejection.',
    [T + 'GoldStrategy.kt', 'app/src/main/java/com/scalper/bot/agents/GoldAgentCycleRunner.kt']),
  s('macd-rsi-momentum', 'breakout', 'MACD histogram and RSI regime momentum', 'Vote with momentum when the MACD histogram and RSI regime agree.', [LIB]),
  s('roc-momentum', 'breakout', 'Rate-of-change momentum', 'Trade the strongest recent price change in its own direction.', ['app/src/main/java/com/scalper/bot/strategy/Indicators.kt'], 'indicator_only', 'roc() exists as an indicator only.'),
  s('inside-bar-nr7', 'breakout', 'Inside bar and NR4/NR7', 'Trade the break of an unusually narrow bar or an inside bar.'),
  s('flags-triangles', 'breakout', 'Flags, pennants, triangles and wedges', 'Trade the continuation break of a tight consolidation after an impulse.'),
  s('news-straddle', 'breakout', 'News straddle', 'Bracket price before a data release and trade whichever side breaks.'),
  // Mean reversion
  s('range-mean-reversion', 'mean_reversion', 'Range mean reversion', 'Fade stretches away from the mean, only while the market is ranging.', [LIB]),
  s('rsi-stochastic-extremes', 'mean_reversion', 'RSI or stochastic extremes', 'Fade overbought and oversold readings in a range.'),
  s('bollinger-reversion', 'mean_reversion', 'Bollinger band reversion', 'Fade closes outside the bands back toward the mean.'),
  s('vwap-reversion', 'mean_reversion', 'VWAP reversion', 'Fade intraday stretches away from VWAP.'),
  s('vwap-bias', 'mean_reversion', 'VWAP directional bias', 'Use price versus VWAP as an intraday bias, not a standalone entry.', [LIB]),
  s('support-resistance-bounce', 'mean_reversion', 'Support and resistance bounce', 'Trade rejections at horizontal levels.'),
  s('pivot-points', 'mean_reversion', 'Pivot points', 'Trade reactions at daily or weekly pivot levels.'),
  s('fibonacci-retracement', 'mean_reversion', 'Fibonacci retracement', 'Enter pullbacks at 38.2, 50 or 61.8 percent of the last swing.'),
  s('magic-lines', 'mean_reversion', 'Swing lines (Magic Lines)', 'Four 1h swing lines say who is in control: buy at the lower lines, sell at the upper lines, stand aside in the middle.', [T + 'MagicLinesStrategy.kt']),
  // Price action
  s('pin-bar', 'price_action', 'Pin bar', 'Trade long-wick rejection candles at meaningful levels.'),
  s('engulfing', 'price_action', 'Engulfing pattern', 'Trade a candle that fully engulfs the prior one at a level.'),
  s('star-doji', 'price_action', 'Morning/evening star and doji', 'Trade multi-candle reversal formations.'),
  s('supply-demand-zones', 'price_action', 'Supply and demand zones', 'Trade the first return to a strong departure zone.'),
  s('double-top-bottom', 'price_action', 'Double top and bottom', 'Trade the neckline break of a twin-extreme reversal.'),
  s('head-and-shoulders', 'price_action', 'Head and shoulders', 'Trade the neckline break of a three-peak reversal.'),
  // Smart money
  s('liquidity-raid', 'smart_money', 'Liquidity sweep (ICT raid)', 'Trade through an extreme, then a close back through it.', [T + 'AuctionMarketStrategyEngine.kt']),
  s('wyckoff-spring-upthrust', 'smart_money', 'Wyckoff spring and upthrust (proxy)', 'Range penetration, close back inside, wick and relative volume.', [T + 'AuctionMarketStrategyEngine.kt']),
  s('value-area-rejection', 'smart_money', 'Value-area / low-volume-node rejection', 'A rejection candle at the edge of a volume-profile area (volume is estimated from OHLCV).', [T + 'AuctionMarketStrategyEngine.kt']),
  s('session-amd', 'smart_money', 'Session accumulation-manipulation-distribution', 'Session-aware AMD model using local exchange-centre time zones.', [T + 'SessionOrderFlowIntelligence.kt']),
  s('order-blocks-fvg', 'smart_money', 'Order blocks and fair value gaps', 'Trade the return to the last opposing candle or an imbalance gap.'),
  s('bos-choch', 'smart_money', 'Break of structure and change of character', 'Trade structural shifts after a sweep.'),
  s('premium-discount', 'smart_money', 'Premium and discount arrays', 'Buy in the discount half and sell in the premium half of a range.'),
  s('wyckoff-full', 'smart_money', 'Wyckoff accumulation and distribution schematics', 'Trade the full phase sequence, not just the spring or upthrust.'),
  // Pattern theory
  s('elliott-wave', 'pattern', 'Elliott wave', 'Count impulse and corrective waves and trade wave three and five.'),
  s('harmonic-patterns', 'pattern', 'Harmonic patterns (Gartley, Bat, Butterfly, Crab)', 'Trade Fibonacci-ratio reversal structures.'),
  s('gann', 'pattern', 'Gann methods', 'Trade angle and time-square relationships.'),
  // Session
  s('session-cycle', 'session', 'Asia-London-New York session cycle', 'What London does to the Asia range sets the expected New York direction.', [T + 'SessionCycleStrategy.kt']),
  s('london-breakout', 'session', 'London breakout', 'Trade the break of the Asian range at the London open.'),
  s('asian-range-fade', 'session', 'Asian range fade', 'Fade the quiet Asian range edges.'),
  s('ny-open-overlap', 'session', 'New York open and overlap', 'Trade the London/New York overlap volatility.'),
  // Scalping
  s('scalp-ema-momentum', 'scalping', 'M1 EMA momentum scalp', 'H1 bias, then an M1 pullback with momentum and RSI confirmation.', ['backend/functions/api/orders/forex-cfd.js']),
  s('gold-ema-momentum-scalp', 'scalping', 'Gold M5/M1 EMA momentum scalp', 'Gold M5 EMA20/EMA50 trend, then an M1 EMA9/EMA21 pullback and directional momentum close.',
    [T + 'GoldStrategy.kt', 'app/src/main/java/com/scalper/bot/agents/GoldAgentCycleRunner.kt']),
  s('spread-scalp', 'scalping', 'Spread and liquidity-rebate scalp', 'Capture the spread with passive quotes.'),
  s('news-scalp', 'scalping', 'News scalp', 'Trade the first impulse after a release.'),
  // Order flow
  s('order-book-imbalance', 'order_flow', 'Order-book imbalance confirmation', 'A strong opposite-side book vetoes a trade; a neutral book creates no direction.', [T + 'SessionOrderFlowIntelligence.kt']),
  s('footprint-delta', 'order_flow', 'Footprint and cumulative delta', 'Trade absorption and delta divergence from executed volume.'),
  // Macro
  s('carry-trade', 'macro', 'Carry trade', 'Hold the higher-yielding currency against the lower-yielding one.'),
  s('central-bank-divergence', 'macro', 'Central-bank policy divergence', 'Trade the currency whose rate path is expected to diverge.'),
  s('economic-data', 'macro', 'Economic data trading', 'Trade surprises in CPI, jobs and growth releases.'),
  s('cot-positioning', 'macro', 'COT positioning', 'Trade extremes in futures positioning.'),
  s('risk-on-off', 'macro', 'Risk-on / risk-off', 'Trade currencies by their sensitivity to global risk appetite.'),
  s('intermarket', 'macro', 'Intermarket analysis', 'Use the dollar index, yields, gold and oil as leading signals.'),
  s('ppp-value', 'macro', 'Purchasing-power value', 'Trade long-run deviations from fair value.'),
  // Quantitative
  s('time-series-momentum', 'quantitative', 'Time-series currency momentum', 'Go long or short each pair by its own past return.'),
  s('cross-sectional-momentum', 'quantitative', 'Cross-sectional currency momentum', 'Long the strongest currencies, short the weakest.'),
  s('pairs-stat-arb', 'quantitative', 'Pairs and statistical arbitrage', 'Trade the spread of cointegrated pairs.'),
  s('triangular-arbitrage', 'quantitative', 'Triangular arbitrage', 'Exploit inconsistent cross rates.'),
  s('volatility-targeting', 'quantitative', 'Volatility targeting', 'Scale position size to recent volatility.'),
  s('sentiment', 'quantitative', 'Sentiment and retail-positioning contrarian', 'Fade crowded retail positioning.'),
  s('ml-models', 'quantitative', 'Machine-learning models', 'Learn entries from features instead of fixed rules.'),
  s('options-strategies', 'quantitative', 'Options strategies', 'Straddles, strangles and risk reversals on currency options.'),
  // Position management
  s('multi-timeframe-confirmation', 'risk_management', 'Multi-timeframe confirmation', 'Require agreement between a higher-timeframe bias and the entry timeframe.',
    [T + 'ForexMultiTimeframeBreakRetest.kt']),
  s('trailing-stop', 'risk_management', 'Trailing stops and partial take-profits', 'Lock in profit behind price and scale out at several targets.', ['docs/INTELLIGENT_TRAILING_STOP.md']),
  s('pyramiding', 'risk_management', 'Pyramiding and scaling in', 'Add to winners as the trade proves itself.'),
  s('grid', 'risk_management', 'Grid trading', 'Place orders at fixed intervals around price. High risk in a trend.'),
  s('martingale', 'risk_management', 'Martingale / anti-martingale', 'Raise size after losses (martingale, can ruin an account) or after wins (anti-martingale).'),
  s('hedging', 'risk_management', 'Correlation hedging', 'Offset exposure with a correlated or inverse pair.'),
]);

export function catalogSummary(list = STRATEGIES) {
  const byStatus = {};
  for (const key of Object.keys(STATUSES)) byStatus[key] = list.filter((x) => x.status === key).length;
  return { total: list.length, byStatus };
}

/** Filters by family, status or a text query (name, summary, id). Unknown filter values match nothing. */
export function filterCatalog({ family, status, q } = {}, list = STRATEGIES) {
  const needle = String(q || '').trim().toLowerCase().slice(0, 80);
  return list.filter((x) => (!family || x.family === family) && (!status || x.status === status)
    && (!needle || `${x.id} ${x.name} ${x.summary}`.toLowerCase().includes(needle)));
}

/** The markdown kept in docs/FOREX_STRATEGY_CATALOG.md. A test fails if the file drifts from this output. */
export function renderCatalogMarkdown(list = STRATEGIES) {
  const { total, byStatus } = catalogSummary(list);
  const lines = [
    '# FX and Gold strategy catalog', '',
    'Generated from `backend/functions/_lib/forex-strategy-catalog.js`; do not edit by hand. Run',
    '`node backend/scripts/generate-strategy-catalog-doc.mjs` after changing the catalog.', '',
    `${total} strategies: ${byStatus.implemented} implemented, ${byStatus.indicator_only} with only a building block, ${byStatus.not_implemented} not implemented.`,
    'The list covers the strategy families traders commonly use; it cannot be exhaustive, because variants are endless.',
    'A strategy is marked implemented only when the files named for it exist in this repository. Implemented does not mean',
    'validated or approved to trade: see `docs/STRATEGY_VALIDATION.md` and the weekend ranking for that.', '',
  ];
  for (const [family, title] of Object.entries(FAMILIES)) {
    const rows = list.filter((x) => x.family === family);
    if (!rows.length) continue;
    lines.push(`## ${title}`, '', '| Strategy | What it does | Status | Where |', '| --- | --- | --- | --- |');
    for (const x of rows) {
      const where = x.where.length ? x.where.map((p) => `\`${p}\``).join('<br>') : '';
      lines.push(`| ${x.name} | ${x.summary}${x.note ? ` ${x.note}` : ''} | ${STATUSES[x.status]} | ${where} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
