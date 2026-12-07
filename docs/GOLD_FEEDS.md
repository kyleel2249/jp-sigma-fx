# Gold agents: data dependencies and feed health

## Audit

Bitget lists exactly one gold contract, **XAUTUSDT** (Tether Gold). `XAUUSDT` and FX perpetuals (`AUDUSDUSDT`, `EURUSDUSDT`, `USDJPYUSDT`) do not exist on Bitget, so they are never requested. Spot gold and the currency rates come from approved external providers.

| Agent | Signal series | Orders | Bitget symbols | External rate |
|---|---|---|---|---|
| gold-xautusdt | Bitget XAUTUSDT | XAUTUSDT | XAUTUSDT | none |
| gold-xauusd | spot XAU/USD | XAUTUSDT | XAUTUSDT | XAUUSD |
| gold-xauaud | XAUTUSDT ÷ AUDUSD | XAUTUSDT proxy, off by default | XAUTUSDT | AUDUSD |
| gold-xaueur | XAUTUSDT ÷ EURUSD | XAUTUSDT proxy, off by default | XAUTUSDT | EURUSD |
| gold-xaujpy | XAUTUSDT × USDJPY | XAUTUSDT proxy, off by default | XAUTUSDT | USDJPY |

Live trades Tether Gold only. The other agents run in Demo; the backend records cross-agent signals without ordering.

## Rate providers (`/api/market/fx`)

Tried in order, first valid answer wins:

1. **Twelve Data** (`TWELVE_DATA_API_KEY`), primary.
2. **Alpha Vantage** (`ALPHAVANTAGE_API_KEY`), fallback. `FX_INTRADAY` requires a plan that includes it.

`FX_PROVIDER_ORDER` (comma list) overrides the order. A provider without a key is `not_configured` and skipped. Neither provider has been called against the live service from this repository's tests; the tests use recorded response shapes.

## Validation

No agent decides on a feed until it passes `validateCandles` (backend) / `FeedValidator` (app): finite and positive prices, consistent OHLC, strictly ordered timestamps, enough completed history (40 bars on 15m, 201 on 1h), and freshness within three bars. Only closed bars are used. Cross series require the newest gold bar and the rate bar to share a timestamp.

## Missing data is not "no opportunity"

- Healthy feed, no setup: `dataStatus: "ok"`, `decision: "NO_TRADE"`.
- Feed missing or rejected: `dataStatus: "data_unavailable"` with the reason and no decision. `/api/strategy/gold-scan` lists these under `dataHealth.agentsWithoutData`. The app shows `DATA UNAVAILABLE: …` and records a technical failure, never `NO_OPPORTUNITY`.

## No error storms

A failing feed backs off 30 s, 60 s, 120 s … up to 10 min (`feed-breaker.js`, `FeedBreaker.kt`) and is not requested during the cooldown. A failure streak is logged once, then at most every 15 minutes with the number of repeats it stands for. Concurrent callers of the FX feed share one upstream request and answers are cached (60 s for 15m, 3 min for 1h).

## Feed health (`GET /api/market/feeds`)

Makes no provider request. Returns the dependency audit per agent, which providers have keys, which feeds are cooling down and why, and the newest validated answer per rate. An agent that needs a rate while no provider is configured is `blocked_no_provider` up front; a failing one is `data_unavailable` with `reason` and `retryInMs`; otherwise `ready_to_scan`.
