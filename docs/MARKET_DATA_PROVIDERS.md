# External market intelligence

> JP SIGMA FX trades currency pairs only. See [FX break-and-retest](FX_BREAK_RETEST.md) and [Forex-only universe](FOREX_ONLY_UNIVERSE.md).

Served by authenticated `GET /api/intelligence?symbol=<pair>` (up to 40 `symbol` values per call). Provider keys stay on the server.

| Provider | Supplies | Key |
|---|---|---|
| Twelve Data | Daily series for the seven majors plus every requested or selected pair | `TWELVE_DATA_API_KEY` (required) |
| Forex Factory | Weekly economic calendar | none |
| Finnhub | Economic calendar (depends on your plan) | `FINNHUB_API_KEY` |
| CoinMarketCal | Crypto catalysts | `COINMARKETCAL_API_KEY` |
| FinancialJuice | Headlines | none |

## Pair coverage

Twelve Data covers any pair of two different ISO currencies, however the pair is written: `EURCHF`, `EUR/CHF`, `EURCHF.s`
(a Bitget CFD symbol with its account suffix) or `GBPUSDUSDT` (a USDT perpetual). The server turns each into one provider
symbol (`EUR/CHF`), so the same pair is one feed, one cache entry and one request whatever its spelling.

- **Candles** (`/api/market/fx`, `/api/market/candle-history`): any valid pair, 1m, 5m, 15m and 1h.
- **Daily context** (`/api/intelligence`, order checks): the seven majors always, plus up to 40 requested or selected pairs.
  The app sends the pair it is scanning; Live order checks send the order's own pair.
- **App feeds**: a selected CFD pair is read from the venue first, and from Twelve Data when the venue feed is empty.
  Backtests use Twelve Data history first for every pair, then the venue pages.

## Configuration

Add keys as GitHub repository secrets (Settings > Secrets and variables > Actions). The deploy job copies them to Cloudflare
and prints, by name only, which market-data keys it received. Environment and Dependabot secrets are not visible to it.
Never put a key in `wrangler.toml` or source code.

## Who uses it

- **Oracle**: macro proxies and the calendar. **Meridian**: the traded pair's daily move, catalysts and headlines.
- Both vote in the strategy library only with live data; backtests never receive it. Chart votes must reach the threshold
  on their own.

## Event window

Within `EVENT_BLOCK_MINUTES` (default 30, `0` disables) of a high-impact USD release, new entries wait and the server
refuses automated Live orders with `high_impact_event_window`. If both calendars are unreachable the status is `error`;
nothing is blocked and nothing is reported as clear. Orders the phone sends directly to Bitget do not pass the server check.

## Quota

The majors refresh every 15 minutes, other pairs hourly, failures after one minute. Extra pairs spend only the per-minute
budget (`FX_TWELVE_DATA_RPM`, 8 on the free plan) that the majors and candle feeds leave, so a long selection fills in over
successive calls: a pair not fetched yet reports `deferred`, never an error, and the agents abstain until it arrives.
A pair Twelve Data does not list, or does not include in your plan, is held for six hours for that pair only. It does not
block the provider, lower its health score or change the fallback order. Caches are per server instance.

## Verification

Check `providerHealth`, `dataQuality` and each instrument's `status` and `timestamp` (`ok`, `deferred`, `stale`, `error`).
`unsupported: true` marks a pair the provider refuses. A configured key is not proof a feed works.
