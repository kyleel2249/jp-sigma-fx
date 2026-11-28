# Market intelligence provider gateway

## Scope and safety

The authenticated Worker exposes a read-only provider gateway. Provider credentials are Cloudflare Worker secrets and are never returned by status endpoints. Requests use fixed provider hosts, an 8-second timeout, a 1 MB response limit, allowlisted resource names and a per-user limit of 30 data requests per rolling hour. No adapter can place, amend, or cancel orders. Existing deterministic risk controls and demo-only execution are unchanged.

## Endpoints

- `GET /v1/data/status` — provider configuration and capability status; does not expose secret values.
- `GET /v1/data/FRED/series?series_id=DGS10` — latest 30 observations for a FRED series.
- `GET /v1/data/ALPACA/crypto_quote?symbol=BTC/USD` — latest Alpaca crypto quote.
- `GET /v1/data/FMP/quote?symbol=AAPL` — FMP quote.
- `GET /v1/data/ALPHAVANTAGE/fx_daily?from=EUR&to=USD` — daily FX candles.
- `GET /v1/data/ALPHAVANTAGE/news?tickers=BTC` — news sentiment feed.
- `GET /v1/data/FINNHUB/quote?symbol=AAPL` — Finnhub quote.
- `GET /v1/data/FINNHUB/news?category=crypto` — Finnhub market news.
- `GET /v1/data/TOKENOMIST/tokens` — token list (optional `token_id=bitcoin,ethereum`).
- `GET /v1/data/TOKENOMIST/upcoming_unlocks` — upcoming unlocks (bounded page size).
- `GET /v1/data/TOKENOMIST/unlock_events?token_id=arbitrum` — unlock schedule for one token.
- `GET /v1/data/QUIVER/congress_trading` — latest disclosed congressional trades.
- `GET /v1/data/QUIVER/congress_trading_by_ticker?symbol=AAPL` — congressional trades for a ticker.
- `GET /v1/data/COINMARKETCAL/events?coins=bitcoin,ethereum&limit=20` — curated crypto event feed.
- `GET /v1/data/COINMARKETCAP/quote?symbol=BTC` — CoinMarketCap quote.
- `GET /v1/data/COINGECKO/price?id=bitcoin` — CoinGecko USD price.
- `GET /v1/data/INFURA/eth_block_number` — Ethereum mainnet block height.

All routes require a valid Firebase bearer token.

## Cloudflare Worker secrets

Configure only the providers you intend to use. Add each secret in Cloudflare Worker settings or with Wrangler; never commit keys or send them in chat.

| Provider | Secret names |
| --- | --- |
| FRED | `FRED_API_KEY` |
| Alpaca | `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY` |
| FMP | `FMP_API_KEY` |
| Tokenomist | `TOKENOMIST_API_KEY` |
| Alpha Vantage | `ALPHAVANTAGE_API_KEY` |
| Finnhub | `FINNHUB_API_KEY` |
| Quiver | `QUIVER_API_KEY` |
| Infura | `INFURA_API_KEY` |
| CoinMarketCap | `COINMARKETCAP_API_KEY` |
| CoinGecko | `COINGECKO_API_KEY` (optional; public API access is used without it) |
| CoinMarketCal | `COINMARKETCAL_API_KEY` |

## Provider coverage

Executable read-only adapters are included for FRED, Alpaca crypto quotes, FMP quotes, Alpha Vantage FX candles/news sentiment, Finnhub quotes/news, Tokenomist token lists/unlock schedules, Quiver congressional-trading data, CoinMarketCal events, CoinMarketCap quotes, CoinGecko prices and Infura Ethereum RPC.

NEWS is sourced through Finnhub and Alpha Vantage. EVENT FEED is sourced through CoinMarketCal and Tokenomist unlock events. FX CANDLES are currently provided through Alpha Vantage daily FX data. The API is on-demand; it does not run continuous polling of every external provider.

## Provider licensing

Tokenomist states that its API data is for personal/non-commercial, non-redistribution use on non-Enterprise plans; redistribution requires an Enterprise commercial license. Do not display or redistribute Tokenomist results in a public/commercial app unless the account license explicitly permits it. Quiver plan terms also vary: personal plans are for personal use, while commercial use requires a commercial plan. The backend does not infer or grant those rights.

## Liquid.trade

Liquid.trade is registered as a safe manual setup. Its published Co-Invest OAuth documentation says the granted token includes both `read` and `trade` scopes. Because this application must enforce read-only access, the backend does not request or store that token and does not connect to the Co-Invest MCP endpoint. Revisit only if Liquid offers an enforceable read-only credential/scope or a documented public read-only market-data API.

## Free-tier and licensing notes

A provider being registered does not mean its API is free, enabled, or licensed for redistribution. Check each provider's current rate limits, plan, commercial-use terms and display/redistribution rights before enabling it in the app. Keep polling bounded and cache where the provider's terms allow. Do not use these feeds as execution prices until the source, freshness, symbol mapping and licensing are independently validated.

## Mobile intelligence overview

The Android dashboard provides an on-demand multi-source overview for BTCUSDT, SOPHUSDT and XAUTUSDT:

- `GET /v1/intelligence/overview?symbol=BTCUSDT` (also `SOPHUSDT` and `XAUTUSDT`) returns the latest stored exchange ticks and available CoinGecko/CoinMarketCap valuation, Finnhub crypto news, CoinMarketCal events, Tokenomist unlocks, FRED 10-year Treasury observations and EUR/USD daily candles.
- Missing provider credentials and upstream failures are reported per source; one failed provider does not prevent the other sources from loading.
- The overview is limited to one request per rolling hour across the app, with an additional per-user ceiling of 10 per hour. This conservative shared cap protects the Alpha Vantage free daily request allowance. It is on-demand, not a background polling service.
- The dashboard summarizes common fields in readable text. When an LLM provider is enabled and a fresh Binance quote is available, the user can request a plain-language explanation of the collected findings. LLM analysis remains advisory and cannot change risk controls or execute orders.
- External source data is not used as an execution price. Exchange market-feed freshness remains a separate control.

The aggregate endpoint makes several external API calls per request. The shared hourly cap is deliberately conservative; provider-specific rate limits and plan terms still apply. Alpha Vantage news sentiment remains available through its dedicated provider endpoint, but the overview uses Finnhub for news to avoid making two Alpha Vantage calls per refresh. Only enable sources that have been configured and are permitted for the intended use.
