# Order flow strategy

Order flow reads **who is actually pushing price** (resting liquidity and aggressive trades) instead of only where price has been. JP SIGMA FX combines five components into one explainable score, applies hard gates, and sends any resulting trade through the existing risk engine.

## Components

| Component | What it measures | Weight |
|---|---|---|
| Order book imbalance | `(bid - ask) / (bid + ask)` notional, top 5/10/25 levels and a distance-weighted figure (12 bps decay) so far-away size counts less | 25% |
| Liquidity walls | Price clusters (1.5 bps buckets within 60 bps) with at least 4x the side's median cluster and at least 8% of side depth; nearest wall per side, closer and bigger counts more | 15% |
| Volume delta | Aggressor buy minus sell notional over 5 minutes, delta ratio, acceleration (second half vs first), large-trade delta (top 5%), cumulative delta | 25% |
| Absorption and rejection | Absorption: heavy one-sided aggression that fails to move price (more so into a wall). Rejection: a closed 1-minute bar with a 60%+ wick on 1.2x+ volume that closed away from the extreme | 15% |
| Multi-timeframe trend | EMA20 vs EMA50, price vs EMA20 and slope on 5m, 15m, 1h, 4h (weights 1, 2, 3, 4) | 20% |

Composite = weighted sum x 100, range -100 to +100.

## Gates (all must pass for a signal)

1. **Data**: order book, recent trades and at least two timeframes loaded.
2. **Freshness**: newest trade no older than 2 minutes.
3. **Spread**: at most 15 bps.
4. **Score**: composite at least +/-45 (55 confirmed, 65 and 4+ agreeing components high conviction).
5. **Agreement**: at least 3 of 5 components agree, and neither book nor delta strongly opposes.
6. **Trend**: weighted bias agrees (0.34+), at least two timeframes agree, and neither 1h nor 4h opposes.
7. **Plan**: stop beyond the nearest protective wall (volatility floor of 1.2 ATR / 0.15%), target at the opposing wall or 2R, reward/risk at least 1.5, and no opposing wall blocking the path.

## Risk management

- The server sizes the trade from your risk limit and stop distance, then does a **dry run through the same pipeline as a real order** (limits, exposure, daily loss, drawdown, stale data, spread cap, loss-streak lockout, emergency stop). The panel shows the result before you can place the order.
- The **Order flow agent** (Trade tab, "order-flow") evaluates up to 5 watchlist pairs per cycle and submits signals through `submitDemoOrder`, so every order passes the full risk engine. Highest confidence per pair wins when several agents signal.
- Demo only. Live execution remains locked.

## API

`GET /v1/orderflow?venue=BINANCE|BITGET&symbol=BTCUSDT` returns the analysis, a risk-sized order, the risk-engine dry-run result and any data errors. Up to 300 requests per hour per user; results are cached for 4 seconds.

The backtest (`strategy=order_flow_lite`) covers what has history: taker volume delta, rejection wicks and multi-timeframe trend (Binance only).

## Limits worth knowing

- Depth is a REST snapshot per request, not a continuous stream, so persistence of walls over time (spoofing detection) is not measured. Large resting orders can be pulled before they trade.
- Exchanges do not publish historical order books, so imbalance and walls cannot be backtested. Only the "lite" parts can.
- Bitget returns only the latest 100 fills, so its delta window is short and noisier than Binance's.
- Signals are decision support, not a profit guarantee. Validate on the Demo account first.
- The exchange response parsers follow the documented public formats and are tested with fixtures; they have not been run against the live endpoints from the build environment.
