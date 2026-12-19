// Candles for the GBPUSDUSDT strategy, analysis, backtests and forward tests.
//
// Bitget is the only market-data source: the public USDT-FUTURES candle endpoints for the same perpetual contract that
// orders are executed on (e.g. GBPUSD -> GBPUSDUSDT). There is no second provider and no spot reference, so analysis,
// backtests, forward tests, strategy signals and execution all see one price basis. The endpoints are public: no key.
//
// A failing feed is put on cooldown; a rate limit or rejected request holds the provider. When nothing valid is
// available the answer is `data_unavailable`: a DATA state that agents must treat as "cannot decide", never as
// "no opportunity".
import { closedCandles, validateCandles, INTERVAL_MS } from './feed-validation.js';
import { cooldown, recordFailure, recordSuccess, shouldReport, snapshot, holdUntil } from './feed-breaker.js';
import { classifyFailure, redact, providerBlock, blockProvider, takeBudget, requestsPerMinute, resetProviderPolicy, noteProviderResult, providerHealth, rankProviders, resetProviderHealth } from './fx-provider-policy.js';
import { fxOpenMsBetween, isFxMarketOpen, fxClosureAt } from './fx-market-hours.js';
import { loadCandles, saveCandles, loadHolds, saveHold } from './fx-store.js';
import { FX_CURRENCIES } from './bitget-cfd.js';
import { bitgetFetch } from './bitget.js';
import { bitgetKlinesUrl, bitgetHistoryKlinesUrl, normalizeBitgetKlines } from './exchanges.js';
import { log } from './http.js';
import { persistCandleObservations, recordProviderFailure, marketDataPriority } from './fx-data-governance.js';

/** The one provider name written to caches, observations and health reports. */
export const BITGET_PROVIDER = 'bitget_futures';
/** Every candle served, cached and stored carries this basis: the executed USDT perpetual. */
export const PRICE_BASIS = 'bitget_usdt_perpetual';

/** Bitget USDT-FUTURES symbol for a canonical six-letter pair ("GBPUSD" -> "GBPUSDUSDT"). */
const bitgetSymbolOf = (code) => `${code}USDT`;
const pairOf = (code) => ({ bitget: bitgetSymbolOf(code) });
/** The pairs always tracked (health reports, backfill). Any other valid currency pair is served too: see canonicalFxPair. */
export const FX_PAIRS = Object.freeze({
  AUDUSD: pairOf('AUDUSD'), EURUSD: pairOf('EURUSD'), GBPUSD: pairOf('GBPUSD'), NZDUSD: pairOf('NZDUSD'),
  USDCAD: pairOf('USDCAD'), USDCHF: pairOf('USDCHF'), USDJPY: pairOf('USDJPY'), GBPJPY: pairOf('GBPJPY'),
  EURGBP: pairOf('EURGBP'), EURJPY: pairOf('EURJPY'), AUDCAD: pairOf('AUDCAD'),
});

/**
 * The six-letter code ("AUDCAD") for any way a trading pair is written: "AUD/CAD", a Bitget CFD symbol with its
 * account suffix ("AUDCAD.s"), a USDT perpetual ("GBPUSDUSDT", or the legacy "GBPUSDT"). Null when it is not a pair of two
 * different ISO currencies.
 */
export function canonicalFxPair(input) {
  let text = String(input ?? '').trim().toUpperCase().replace('/', '').replace(/\.[A-Z0-9]{1,6}$/, '');
  if (text.endsWith('USDT') && [3, 6].includes(text.length - 4)) text = text.slice(0, -4);
  if (text.length === 3 && text !== 'USD') text += 'USD';
  if (!/^[A-Z]{6}$/.test(text)) return null;
  const base = text.slice(0, 3), quote = text.slice(3);
  return base !== quote && FX_CURRENCIES.has(base) && FX_CURRENCIES.has(quote) ? text : null;
}
/** Bitget symbol for a canonical pair; null for anything canonicalFxPair rejects. */
export const fxPairSpec = (pair) => { const code = canonicalFxPair(pair); return code ? (FX_PAIRS[code] || pairOf(code)) : null; };
// `bitget` is the interval key understood by exchanges.js (it maps 1h to Bitget's "1H").
export const FX_INTERVALS = Object.freeze({ '1m': { bitget: '1m' }, '5m': { bitget: '5m' }, '15m': { bitget: '15m' }, '1h': { bitget: '1h' } });
// H4 candles are aggregated from validated closed H1 candles by the consuming strategy.
export const MIN_BARS = Object.freeze({ '1m': 80, '5m': 80, '15m': 40, '1h': 60 });

// Only two request sizes, so callers cannot multiply upstream requests by varying `limit`. The two extra bars cover the
// forming candle, which is removed before validation. Bitget serves 1000 bars from the latest-candles endpoint and 200
// per history page, so the full size is bounded by the Worker subrequest limit.
const STANDARD_SIZE = 400;
const FULL_SIZE = 3000;
const LATEST_LIMIT = 1000;
const HISTORY_PAGE = 200;
const MAX_HISTORY_PAGES = 10;
const sizeFor = (limit) => (limit <= STANDARD_SIZE ? STANDARD_SIZE : FULL_SIZE);

/** One Bitget request; the answer is the normalised, oldest-first candle list or a thrown, classifiable error. */
async function readBitget(url, env, fetchImpl) {
  const response = await bitgetFetch(env, fetchImpl)(url);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.msg ? `:${String(payload.msg).slice(0, 120)}` : '';
    throw Object.assign(new Error(`http_${response.status}${detail}`), { httpStatus: response.status });
  }
  if (!payload || payload.code !== '00000') {
    const msg = String(payload?.msg || 'invalid_payload').slice(0, 160);
    // Bitget names the symbol when the contract is not listed: report that as an unsupported symbol, not a feed fault.
    throw new Error(/symbol/i.test(msg) ? `provider_error:symbol not supported on Bitget USDT-FUTURES: ${msg}` : `provider_error:${msg}`);
  }
  const candles = normalizeBitgetKlines(payload);
  if (!candles) throw new Error('invalid_payload');
  return candles;
}

async function bitgetFuturesCandles(env, pair, interval, size, { fetchImpl }) {
  const spec = fxPairSpec(pair);
  if (!spec) throw new Error('provider_error:symbol not supported on Bitget USDT-FUTURES');
  const wanted = Math.min(size + 2, FULL_SIZE + 2);
  const key = FX_INTERVALS[interval].bitget;
  const rows = await readBitget(bitgetKlinesUrl({ symbol: spec.bitget, interval: key, limit: Math.min(wanted, LATEST_LIMIT) }), env, fetchImpl);
  let oldest = rows.length ? rows[0].t : null;
  for (let page = 0; oldest != null && rows.length < wanted && page < MAX_HISTORY_PAGES; page += 1) {
    const older = (await readBitget(bitgetHistoryKlinesUrl({ symbol: spec.bitget, interval: key, limit: HISTORY_PAGE, endTime: oldest }), env, fetchImpl))
      .filter((c) => c.t < oldest);
    if (!older.length) break;
    rows.unshift(...older);
    oldest = older[0].t;
  }
  const seen = new Set();
  return rows.sort((a, b) => a.t - b.t).filter((c) => (seen.has(c.t) ? false : seen.add(c.t))).slice(-wanted);
}

export const PROVIDERS = Object.freeze({
  [BITGET_PROVIDER]: {
    configured: () => true,   // public market-data endpoints: no credentials involved
    candles: bitgetFuturesCandles,
  },
});

export const providerOrder = () => Object.keys(PROVIDERS);

const cache = new Map();      // pair:interval -> { at, size, provider, candles }
const inflight = new Map();   // pair:interval:size -> Promise
/** Only Bitget perpetual candles are usable; anything an earlier version stored from another source is ignored. */
const usable = (entry) => Boolean(entry) && entry.provider === BITGET_PROVIDER && Array.isArray(entry.candles) && entry.candles.length > 0;

const validate = (candles, interval, now) => validateCandles(candles, { interval, minBars: MIN_BARS[interval], now, ageOf: fxOpenMsBetween });

/** A cached series needs no refresh until the bar after its newest one can have closed. */
function isCurrent(entry, interval, now) {
  const barMs = INTERVAL_MS[interval];
  const sinceFetch = now - entry.at;
  if (sinceFetch < 0) return false;
  if (!isFxMarketOpen(now)) return sinceFetch < 15 * 60_000;
  const lastBarAt = entry.candles[entry.candles.length - 1].t;
  const cadenceMs = marketDataPriority(new Date(now)).recommendedRefreshSeconds * 1000;
  return now < lastBarAt + 2 * barMs || sinceFetch < cadenceMs;   // refresh cadence tightens in London/New York sessions
}

const answer = (pair, interval, entry, limit, attempts, extra = {}) => {
  const candles = entry.candles.slice(-limit);
  return { ok: true, pair, interval, provider: entry.provider, priceBasis: PRICE_BASIS, candles, lastBarAt: candles[candles.length - 1].t, attempts, ...extra };
};

/**
 * True when the newest closed bar is recent enough to price a new order: the market is open and the bar closed no
 * longer ago than one bar plus a minute of publication delay.
 */
export function isFreshForExecution(feed, interval, now = Date.now()) {
  const barMs = INTERVAL_MS[interval];
  if (!feed?.ok || !barMs || !Number.isFinite(feed.lastBarAt) || !isFxMarketOpen(now)) return false;
  return now - (feed.lastBarAt + barMs) <= barMs + 60_000;
}

/**
 * Returns { ok:true, provider, candles, lastBarAt, attempts } with closed, validated candles (newest `limit`), or
 * { ok:false, status:'data_unavailable', attempts, retryInMs? } listing why the provider was skipped or rejected.
 * `cached` marks a reused answer; `servedFromLastGood` marks one returned because Bitget failed just now.
 */
export async function getFxCandles(env, requestedPair, interval, { limit = STANDARD_SIZE, fetchImpl = fetch, now = Date.now() } = {}) {
  const pair = canonicalFxPair(requestedPair);
  if (!pair) return { ok: false, status: 'unsupported_pair', attempts: [] };
  if (!FX_INTERVALS[interval]) return { ok: false, status: 'unsupported_interval', attempts: [] };
  const wanted = Math.min(Math.max(Math.trunc(Number(limit)) || STANDARD_SIZE, 1), FULL_SIZE);
  const size = sizeFor(wanted);
  const feedKey = `${pair}:${interval}`;
  const hit = cache.get(feedKey);
  if (usable(hit) && hit.size >= size && isCurrent(hit, interval, now)) return answer(pair, interval, hit, wanted, [{ provider: hit.provider, status: 'cached' }], { cached: true });

  const flightKey = `${feedKey}:${size}`;
  let run = inflight.get(flightKey);   // concurrent callers share one upstream request
  if (!run) {
    run = refresh(env, pair, interval, size, fetchImpl, now).finally(() => inflight.delete(flightKey));
    inflight.set(flightKey, run);
  }
  const { entry, attempts, ...extra } = await run;
  if (entry) return answer(pair, interval, entry, wanted, attempts, extra);
  return { ok: false, status: 'data_unavailable', pair, interval, attempts, ...extra };
}

async function refresh(env, pair, interval, size, fetchImpl, now) {
  const feedKey = `${pair}:${interval}`;
  const [shared, holds] = await Promise.all([loadCandles(env, pair, interval), loadHolds(env, now)]);
  if (usable(shared) && shared.size >= size && isCurrent(shared, interval, now) && validate(shared.candles, interval, now).ok) {
    cache.set(feedKey, shared);
    return { entry: shared, attempts: [{ provider: shared.provider, status: 'cached' }], cached: true };
  }
  for (const hold of holds) if (PROVIDERS[hold.provider]) blockProvider(hold.provider, hold.reason, hold.until);

  const attempts = [];
  for (const name of rankProviders(providerOrder(env), env)) {
    const provider = PROVIDERS[name];
    if (!provider.configured(env)) { attempts.push({ provider: name, status: 'not_configured' }); continue; }
    const held = providerBlock(name, now);
    if (held) { attempts.push({ provider: name, status: 'cooling_down', reason: held.reason, retryInMs: held.retryInMs }); continue; }
    const key = `fx:${name}:${feedKey}`;
    const wait = cooldown(key, now);
    if (wait) { attempts.push({ provider: name, status: 'cooling_down', reason: wait.reason, retryInMs: wait.retryInMs }); continue; }
    if (!takeBudget(name, env, now)) { attempts.push({ provider: name, status: 'throttled', reason: 'per_minute_budget', retryInMs: 60_000 }); continue; }
    const started = Date.now();
    try {
      const closed = closedCandles(await provider.candles(env, pair, interval, size, { fetchImpl, now }), interval, now);
      const verdict = validate(closed, interval, now);
      if (!verdict.ok) throw new Error(`rejected:${verdict.reason}`);
      recordSuccess(key);
      noteProviderResult(name, true, Date.now() - started, now);
      attempts.push({ provider: name, status: 'ok' });
      const entry = { at: now, size, provider: name, priceBasis: PRICE_BASIS, candles: closed.slice(-size) };
      cache.set(feedKey, entry);
      await persistCandleObservations(env, pair, interval, name, closed, now).catch(() => 0);
      await saveCandles(env, pair, interval, entry);
      return { entry, attempts };
    } catch (e) {
      await recordProviderFailure(env, name, pair, interval, now).catch(() => false);
      const full = redact(e?.message || e, env);
      const failure = classifyFailure(full, e?.httpStatus, now);
      // Rate limits and rejected requests hold the whole provider already; only feed-level failures lower its health score.
      // A pair Bitget does not list says nothing about Bitget's health either.
      if (failure.scope === 'feed') noteProviderResult(name, false, null, now);
      const reason = full.slice(0, 100);
      let retryInMs;
      if (failure.scope === 'provider') {
        blockProvider(name, failure.kind, failure.until);
        await saveHold(env, name, failure.kind, failure.until);
        retryInMs = failure.until - now;
      } else if (failure.scope === 'symbol') {
        // Bitget does not list a perpetual for this pair: hold only that feed.
        holdUntil(key, failure.kind, failure.until);
        retryInMs = failure.until - now;
      } else {
        retryInMs = recordFailure(key, reason, now).until - now;
      }
      const reportKey = failure.scope === 'provider' ? `fxp:${name}` : key;
      const r = shouldReport(reportKey, now);
      if (r.report) log('fx_feed_provider_failed', { provider: name, pair, interval, kind: failure.kind, reason, repeatsSuppressed: r.suppressed });
      attempts.push({ provider: name, status: 'failed', reason, retryInMs });
    }
  }

  // Bitget failed: an earlier Bitget answer is still usable if it passes the same validation now.
  const previous = [cache.get(feedKey), shared].filter((e) => usable(e) && validate(e.candles, interval, now).ok)
    .sort((a, b) => b.candles[b.candles.length - 1].t - a.candles[a.candles.length - 1].t)[0];
  if (previous) return { entry: previous, attempts, servedFromLastGood: true };
  const waits = attempts.map((a) => a.retryInMs).filter((ms) => ms > 0);
  return { entry: null, attempts, ...(waits.length ? { retryInMs: Math.min(...waits) } : {}) };
}

export const resetFxFeed = () => { cache.clear(); inflight.clear(); resetProviderPolicy(); resetProviderHealth(); };

/**
 * What the candle feed looks like right now, without making any request: whether the provider is held, which feeds are
 * cooling down, and the newest validated answer per pair. Used by /api/market/feeds.
 */
export async function fxFeedHealthShared(env, now = Date.now()) {
  for (const hold of await loadHolds(env, now)) if (PROVIDERS[hold.provider]) blockProvider(hold.provider, hold.reason, hold.until);
  return fxFeedHealth(env, now);
}

export function fxFeedHealth(env, now = Date.now()) {
  const providers = providerOrder(env).map((name) => {
    const held = providerBlock(name, now);
    return { name, configured: PROVIDERS[name].configured(env), requestsPerMinute: requestsPerMinute(name, env),
      health: providerHealth(name), ...(held ? { held: held.reason, retryInMs: held.retryInMs } : {}) };
  });
  return {
    marketOpen: isFxMarketOpen(now),
    closure: fxClosureAt(now),
    attemptOrder: rankProviders(providerOrder(env), env),
    priceBasis: PRICE_BASIS,
    providers,
    cooling: snapshot(now).filter((f) => f.key.startsWith('fx:') && f.retryInMs > 0),
    lastGood: [...cache.entries()].map(([key, v]) => ({ feed: key, provider: v.provider, lastBarAt: v.candles[v.candles.length - 1].t, answeredAgoMs: now - v.at })),
    anyProviderConfigured: providers.some((p) => p.configured),
  };
}
export { INTERVAL_MS };
