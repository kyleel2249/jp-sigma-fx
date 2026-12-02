# Profit-first aggressive scalping policy

JP SIGMA FX's autonomous Bybit and Bitget USDT-perpetual bots now prioritize profit-seeking scalping opportunities.

## Behaviour

- Rank candidates by directional confidence, spread quality and market-regime context instead of selecting a random pair.
- Use lower candidate and multi-timeframe score thresholds to increase qualified opportunities.
- Treat volatility as a potential trading opportunity rather than a blanket veto; 5m/15m direction agreement and higher-timeframe contradiction checks remain.
- Use confidence-based position sizing. The computed allocation is always at or below the capital amount configured by the user.
- Use structural liquidity/auction targets with a 1.2R minimum reward-to-risk and a 2.5% maximum structural stop distance.
- Run crypto-perpetual scanning 24/7, including weekends.
- Increase default portfolio capacity to 8 positions, $2,500 total notional, $1,000 per-symbol notional, and $500 per order. Default maximum leverage is 50x, subject to each exchange contract's own limits.

## Drawdown policy

There is no automatic daily realized-loss stop or consecutive-loss stop in the default profit-first policy. Realized PnL and loss streaks continue to be recorded for reporting and strategy evaluation. The policy does not define a maximum account drawdown threshold.

## Execution-integrity controls retained

Profit-first does not mean sending invalid or duplicate orders. The system still requires valid and fresh prices, valid order parameters, exchange contract compliance, idempotent order creation, reconciliation of ambiguous outcomes, portfolio exposure ceilings, and exchange-side TP/SL protection. The kill switch remains available.

The configured capital is an allocation ceiling; confidence-based sizing can scale below it but will not silently increase it. No software change can guarantee profit. Fees, funding, slippage, liquidation and market gaps can produce losses that exceed the expected trade-level outcome.
