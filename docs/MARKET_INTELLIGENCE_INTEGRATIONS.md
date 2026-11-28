# Market intelligence provider gateway

## Scope and safety

The authenticated Worker exposes a read-only provider gateway. Provider credentials are Cloudflare Worker secrets and are never returned by status endpoints. Requests use fixed provider hosts, a bounded timeout, a 1 MB response limit, and allowlisted resource names. No adapter can place, amend, or cancel orders. Existing deterministic risk controls and demo-only execution are unchanged.

## Endpoints

- `GET /v1/data/status` — provider configuration and capability status; does not expose secret values.
- `GET /v1/data/FRED/series?series_id=DGS10` — latest 30 observations for a FRED series.
- `GET /v1/data/ALPACA/crypto_quote?symbol=BTC/USD` — latest Alpaca crypto quote.
- `GET /v1/data/FMP/quote?symbol=AAPL` — FMP quote.
- `GET /v1/data/ALPHAVANTAGE/fx_daily?from=EUR&to=USD` — daily FX candles.\n- `GET /v1/data/ALPHAVANTAGE/news?tickers=BTC` — news sentiment feed.\n- `GET /v1/data/TOKENOMIST/tokens` — token list (optional `token_id=bitcoin,ethereum`).\n- `GET /v1/data/TOKENOMIST/upcoming_unlocks` — upcoming unlocks (bounded page size).\n- `GET /v1/data/TOKENOMIST/unlock_events?token_id=arbitrum` — unlock schedule for one token.\n- `GET /v1/data/QUIVER/congress_trading` — latest disclosed congressional trades.\n- `GET /v1/data/QUIVER/congress_trading_by_ticker?symbol=AAPL` — congressional trades for a ticker.\n- `GET /v1/data/COINMARKETCAL/events?coins=bitcoin,ethereum&limit=20` — curated crypto event feed.
- `GET /v1/data/FINNHUB/quote?symbol=AAPL` — Finnhub quote.
- `GET /v1/data/FINNHUB/news?category=crypto` — Finnhub market news.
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
| CoinGecko | `COINGECKO_API_KEY` (optional for public/demo access) |
| CoinMarketCal | `COINMARKETCAL_API_KEY` |

## Provider coverage and staged adapters

The registry includes all requested services and the logical NEWS, EVENT FEED and FX CANDLES categories. The first executable adapters cover FRED, Alpaca crypto quotes, FMP quotes, Alpha Vantage daily FX candles, Finnhub quotes/news, CoinMarketCap quotes, CoinGecko prices and Infura Ethereum read-only RPC.

Tokenomist, Quiver and CoinMarketCal are registered and expose their configuration state, but their fetch adapters are deliberately withheld until the exact current API plan, endpoint, authentication header and permitted usage are verified. The gateway returns `PROVIDER_ENDPOINT_REQUIRES_VERIFIED_CONTRACT` rather than guessing an endpoint or silently returning fabricated data.

## Provider licensing\n\nTokenomist states that its API data is for personal/non-commercial, non-redistribution use on non-Enterprise plans; redistribution requires an Enterprise commercial license. Do not display or redistribute Tokenomist results in a public/commercial app unless the account license explicitly permits it. Quiver plan terms also vary: personal plans are for personal use, while commercial use requires a commercial plan. The backend does not infer or grant those rights.\n\n## Liquid.trade

Liquid.trade is registered as a safe manual setup. Its published Co-Invest OAuth documentation says the granted token includes both `read` and `trade` scopes. Because this application must enforce read-only access, the backend does not request or store that token and does not connect to the Co-Invest MCP endpoint. Revisit only if Liquid offers an enforceable read-only credential/scope or a documented public read-only market-data API.

## Free-tier and licensing notes

A provider being registered does not mean its API is free, enabled, or licensed for redistribution. Check each provider's current rate limits, plan, commercial-use terms and display/redistribution rights before enabling it in the app. Keep polling bounded and cache where the provider's terms allow. Do not use these feeds as execution prices until the source, freshness, symbol mapping and licensing are independently validated.
