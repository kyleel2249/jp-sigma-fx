# External market intelligence provider setup

The authenticated `GET /api/intelligence` endpoint now aggregates the following sources server-side:

- **Forex Factory**: weekly economic calendar JSON export, including scheduled time, currency/country, impact, actual, forecast and previous values.
- **Finnhub**: secondary economic calendar source and daily FX context when Twelve Data is unavailable.
- **FinancialJuice**: public RSS headlines for market-moving news. This is a headlines feed, not the paid FinancialJuice economic-calendar API.
- **CoinMarketCal**: curated upcoming crypto catalysts. Event impact can be null depending on the subscription tier; the integration preserves unknown impact rather than inventing a score.
- **Twelve Data**: daily XAU/USD, FX and silver series used for timestamp-aligned returns and rolling correlations to gold.
- **FRED**: US Treasury yields, real yields and breakeven inflation series.

## Configure encrypted Cloudflare Pages secrets

For the `jp-bots` project, configure these secrets in Production and Preview as required:

- `FINNHUB_API_KEY`
- `COINMARKETCAL_API_KEY`
- `TWELVE_DATA_API_KEY`
- `FRED_API_KEY`

FinancialJuice RSS and the Forex Factory weekly JSON export do not require API credentials in this integration. Never put provider keys in `wrangler.toml`, source code, Android configuration, GitHub commits, or chat messages.

Use **Workers & Pages → jp-bots → Settings → Variables and Secrets → Add → Secret**. Alternatively, from a trusted terminal with Wrangler authenticated:

```sh
cd backend
npx wrangler pages secret put FINNHUB_API_KEY --project-name jp-bots
npx wrangler pages secret put COINMARKETCAL_API_KEY --project-name jp-bots
npx wrangler pages secret put TWELVE_DATA_API_KEY --project-name jp-bots
npx wrangler pages secret put FRED_API_KEY --project-name jp-bots
```

Paste each key only into Wrangler's secure prompt. Deploy/restart Pages after changing bindings so new isolates receive them.

## Oracle and Meridian data flow

- **Oracle** receives the normalized macro calendar status and high-impact event-window flag. The event blackout is recalculated against the current clock on each cache hit.
- **Meridian** receives normalized macro event summaries, relevant CoinMarketCal catalysts, FinancialJuice headlines, and the existing timestamp-aligned cross-asset/rates context.
- **Meridian** matches crypto catalysts and headlines against the currently analyzed instrument. Unknown impact, stale data, and missing provider responses remain explicit; they are not treated as neutral evidence.
- Provider status is returned in `providerHealth`; data quality is returned in `dataQuality`.

## Verification

Call authenticated `GET /api/intelligence` and inspect:

- `economicEvents.status`, `economicEvents.sources`, and `economicEvents.freshness`
- `cryptoEvents.status` and `cryptoEvents.events`
- `financialNews.status` and `financialNews.items`
- `providerHealth.forexFactory`, `providerHealth.finnhub`, `providerHealth.coinMarketCal`, and `providerHealth.financialJuice`
- `correlatedMarkets.configuredProviders` and each instrument's `source`, `status`, `timestamp`, and `correlationToGold`

A provider is **configured** only when its required secret exists. It is **working** only when the corresponding feed reports `status: ok`. The FinancialJuice RSS feed is cached to limit request frequency. CoinMarketCal is cached to respect plan quotas. Twelve Data daily bars are macro/cross-asset context, not tick-level CVD or order-flow data; exchange trades and order books remain the source for those execution signals.

## Source terms and data rights

Forex Factory's notices restrict copying, republication and redistribution of its calendar compilation without permission. The current adapter consumes the same weekly JSON export already referenced by the Android app, for this private authenticated workflow; obtain written permission before redistributing the feed or exposing it as a public calendar. FinancialJuice's RSS feed is used for headlines only; its paid API is required for the dedicated real-time calendar channel.

## Caching and failure handling

Combined intelligence is cached for five minutes per provider configuration. High-impact-event blocking is recalculated against the current time on every cache hit. Individual source failures are reported in `providerHealth` and do not erase successful responses from other sources. Missing or stale data is not converted into a neutral/positive signal.
