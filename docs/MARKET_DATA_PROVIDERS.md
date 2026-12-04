# External market intelligence provider setup

JP SIGMA FX uses **Twelve Data as its only configured external market-intelligence provider** for Oracle and Meridian.

- **Twelve Data** supplies daily XAU/USD, FX, crypto and token time series used for timestamp-aligned returns, risk-asset breadth, and rolling correlations to XAU/USD and BTC/USD.
- **Oracle** consumes the shared market snapshot to assess broad risk appetite and gold/FX proxies.
- **Meridian** consumes the same snapshot for cross-asset correlation analysis.
- The Twelve Data API does **not** provide a scheduled economic-event calendar. Oracle must report scheduled event risk as unverified; it must not claim that there are no high-impact events.

## Configure the Cloudflare secret

The `jp-bots` Cloudflare Pages backend reads the server-only secret:

- `TWELVE_DATA_API_KEY`
- `FRED_API_KEY`

Set it as an encrypted Pages secret for Production and Preview environments as required:

**Workers & Pages → jp-bots → Settings → Variables and Secrets → Add → Secret**

Never put the key in `wrangler.toml`, Android configuration, source code, GitHub commits, or chat messages. The Android app calls the authenticated backend endpoint and never receives the provider key.

The local development template is `backend/.dev.vars.example`. Copy it to `.dev.vars` and provide the key locally; never commit the real `.dev.vars` file.

## Verification

Call authenticated `GET /api/intelligence` and inspect:

- `economicEvents.status`, `economicEvents.sources`, and `economicEvents.freshness`
- `cryptoEvents.status` and `cryptoEvents.events`
- `financialNews.status` and `financialNews.items`
- `providerHealth.forexFactory`, `providerHealth.finnhub`, `providerHealth.coinMarketCal`, and `providerHealth.financialJuice`
- `correlatedMarkets.configuredProviders` and each instrument's `source`, `status`, `timestamp`, and `correlationToGold`

A provider is **configured** only when its required secret exists. It is **working** only when the corresponding feed reports `status: ok`. The FinancialJuice RSS feed is cached to limit request frequency. CoinMarketCal is cached to respect plan quotas. Twelve Data daily bars are macro/cross-asset context, not tick-level CVD or order-flow data; exchange trades and order books remain the source for those execution signals.

- `oracleMarketContext.provider` and `oracleMarketContext.status`
- `correlatedMarkets.configuredProviders.twelveData`
- Each instrument's `source`, `status`, `timestamp`, `changePercent`, `correlationToGold`, and `correlationToBtc`
- `dataQuality.oracleMarket` and `dataQuality.marketInstruments`

A configured key is not proof that the feed is working. Oracle and Meridian should only use instruments with `status: ok` and fresh timestamps. Insufficient or stale observations remain unavailable and produce an abstention, not a fabricated neutral signal.

Twelve Data daily bars are macro/cross-asset context, not tick-level CVD, order-book or trade-tape data. Exchange order-book and trade feeds remain the source for those execution signals.

## Request caching

The backend caches the shared Twelve Data snapshot for 15 minutes to avoid repeatedly consuming API quota during rapid agent scans. The cache is keyed by the provider secret and configured symbol list; the secret itself is never returned or logged.
