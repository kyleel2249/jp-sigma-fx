# External market intelligence

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

Served by authenticated `GET /api/intelligence?symbol=<contract>`. Provider keys stay on the server.

| Provider | Supplies | Key |
|---|---|---|
| Twelve Data | Daily series for XAUT, SOL, SOPH and the requested contract | `TWELVE_DATA_API_KEY` (required) |
| Forex Factory | Weekly economic calendar | none |
| Finnhub | Economic calendar (depends on your plan) | `FINNHUB_API_KEY` |
| CoinMarketCal | Crypto catalysts | `COINMARKETCAL_API_KEY` |
| FinancialJuice | Headlines | none |

## Configuration

Add keys as GitHub repository secrets (Settings > Secrets and variables > Actions). The deploy job copies them to Cloudflare
and prints, by name only, which market-data keys it received. Environment and Dependabot secrets are not visible to it.
Never put a key in `wrangler.toml` or source code.

## Who uses it

- **Oracle**: macro proxies and the calendar. **Meridian**: the traded asset's daily move, catalysts and headlines.
- Both vote in the strategy library only with live data; backtests never receive it. Chart votes must reach the threshold
  on their own.

## Event window

Within `EVENT_BLOCK_MINUTES` (default 30, `0` disables) of a high-impact USD release, new entries wait and the server
refuses automated Live orders with `high_impact_event_window`. If both calendars are unreachable the status is `error`;
nothing is blocked and nothing is reported as clear. Orders the phone sends directly to Bitget do not pass the server check.

## Quota

XAUT, SOL and SOPH refresh every 15 minutes, other contracts hourly, failures after one minute. Caches are per server
instance. Long pair lists can exceed a free Twelve Data plan; affected pairs show an error and the agents abstain.

## Verification

Check `providerHealth`, `dataQuality` and each instrument's `status` and `timestamp`. A configured key is not proof a feed works.
