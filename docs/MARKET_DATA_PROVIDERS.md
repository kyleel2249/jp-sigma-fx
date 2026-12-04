# External market intelligence provider setup

The backend has server-side adapters for:

- **Trading Economics**: primary economic calendar. Finnhub remains the fallback calendar.
- **Twelve Data**: daily XAU/USD, FX and silver series used for timestamp-aligned returns and rolling correlations to gold.
- **FRED**: US Treasury yields, real yields and breakeven inflation series.
- **Finnhub**: calendar fallback and daily FX context when Twelve Data is not configured.

## Configure secrets in Cloudflare Pages

Set these as **encrypted Pages secrets** for the `jp-bots` project, for both Production and Preview environments if Preview should use the same feeds:

- `TRADING_ECONOMICS_API_KEY`
- `TWELVE_DATA_API_KEY`

Use the Cloudflare dashboard: **Workers & Pages → jp-bots → Settings → Variables and Secrets → Add → Secret**. Never put either key in `wrangler.toml`, source code, Android configuration, GitHub commits, or chat messages.

Alternatively, from a trusted terminal with Wrangler authenticated:

```sh
cd backend
npx wrangler pages secret put TRADING_ECONOMICS_API_KEY --project-name jp-bots
npx wrangler pages secret put TWELVE_DATA_API_KEY --project-name jp-bots
```

Paste each provider's key only into the secure prompt. Restart/redeploy the Pages project after changing secrets so the next isolate receives the new bindings.

## Verification

Call the authenticated `GET /api/intelligence` endpoint from the app. Inspect:

- `economicEvents.provider`, `economicEvents.status`, and `economicEvents.freshness`
- `correlatedMarkets.configuredProviders.tradingEconomics`
- `correlatedMarkets.configuredProviders.twelveData`
- Each instrument's `source`, `status`, `timestamp`, and `correlationToGold`

A provider is **configured** only when its secret is present. It is **working** only when the corresponding feed reports `status: ok` with fresh timestamps. Twelve Data's daily bars are macro/cross-asset context, not tick-level CVD or order-flow data. Exchange trades and order-book feeds remain the source for those execution signals.

## Request limits and caching

The backend caches combined intelligence for five minutes per provider configuration. High-impact-event blocking is recalculated against the current time on every cache hit, so the event-window gate does not age with the cached payload. Missing or stale data is not converted into a neutral/positive signal.
