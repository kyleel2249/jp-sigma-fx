// Currency rates for the synthetic retest crosses and the Forex strategies. Providers are tried in order and every answer
// is validated before it is returned.
//
//   1. Twelve Data   (TWELVE_DATA_API_KEY)   primary
//   2. Alpha Vantage (ALPHAVANTAGE_API_KEY)  FX_INTRADAY needs a plan that includes it
//   3. Bitget CFD    (BITGET_* credentials)  forex CFD candles from the execution venue
//
// A provider without a key is `not_configured` (skipped, not an error). A failing feed is put on cooldown; a rate limit,
// exhausted quota or rejected key holds the whole provider. When nothing valid is available the answer is
// `data_unavailable`: a DATA state that agents must treat as "cannot decide", never as "no opportunity".
import { closedCandles, validateCandles, INTERVAL_MS } from './feed-validation.js';
import { cooldown, recordFailure, recordSuccess, shouldReport, snapshot, holdUntil } from './feed-breaker.js';
import { classifyFailure, redact, providerBlock, blockProvider, takeBudget, requestsPerMinute, resetProviderPolicy, noteProviderResult, providerHealth, rankProviders, resetProviderHealth } from './fx-provider-policy.js';
import { fxOpenMsBetween, isFxMarketOpen, fxClosureAt } from './fx-market-hours.js';
import { loadCandles, saveCandles, loadHolds, saveHold } from './fx-store.js';
import { getBitgetCfdCandles, bitgetCfdBase, FX_CURRENCIES } from './bitget-cfd.js';
import { log } from './http.js';
import { persistCandleObservations, recordProviderFailure, marketDataPriority, compareSpotProviderCandles } from './fx-data-governance.js';

const pairOf = (base, quote) => ({ twelve: `${base}/${quote}`, av: [base, quote] });
/** The pairs always tracked (health reports, backfill). Any other valid currency pair is served too: see canonicalFxPair. */
export const FX_PAIRS = Object.freeze({
  AUDUSD: pairOf('AUD', 'USD'), EURUSD: pairOf('EUR', 'USD'), GBPUSD: pairOf('GBP', 'USD'), NZDUSD: pairOf('NZD', 'USD'),
  USDCAD: pairOf('USD', 'CAD'), USDCHF: pairOf('USD', 'CHF'), USDJPY: pairOf('USD', 'JPY'), GBPJPY: pairOf('GBP', 'JPY'),
  EURGBP: pairOf('EUR', 'GBP'), EURJPY: pairOf('EUR', 'JPY'), AUDCAD: pairOf('AUD', 'CAD'),
});

/**
 * The six-letter spot code ("AUDCAD") for any way a trading pair is written: "AUD/CAD", a Bitget CFD symbol with its
 * account suffix ("AUDCAD.s"), a USDT perpetual ("GBPUSDUSDT", or the legacy "GBPUSDT"). Null when it is not a pair of two
 * different ISO currencies, so the selected pairs of any account reach Twelve Data and not only a fixed list.
 */
export function canonicalFxPair(input) {
  let text = String(input ?? '').trim().toUpperCase().replace('/', '').replace(/\.[A-Z0-9]{1,6}$/, '');
  if (text.endsWith('USDT') && [3, 6].includes(text.length - 4)) text = text.slice(0, -4);
  if (text.length === 3 && text !== 'USD') text += 'USD';
  if (!/^[A-Z]{6}$/.test(text)) return null;
  const base = text.slice(0, 3), quote = text.slice(3);
  return base !== quote && FX_CURRENCIES.has(base) && FX_CURRENCIES.has(quote) ? text : null;
}
/** Provider symbols for a canonical pair; null for anything canonicalFxPair rejects. */
export const fxPairSpec = (pair) => { const code = canonicalFxPair(pair); return code ? (FX_PAIRS[code] || pairOf(code.slice(0, 3), code.slice(3))) : null; };
export const FX_INTERVALS = Object.freeze({ '1m': { twelve: '1min', av: '1min' }, '5m': { twelve: '5min', av: '5min' }, '15m': { twelve: '15min', av: '15min' }, '1h': { twelve: '1h', av: '60min' } });
// H4 candles are aggregated from validated closed H1 candles by the consuming strategy.
export const MIN_BARS = Object.freeze({ '1m': 80, '5m': 80, '15m': 40, '1h': 60 });

// Only two request sizes, so callers cannot multiply upstream requests by varying `limit`. The two extra bars cover the
// forming candle, which is removed before validation.
const STANDARD_SIZE = 400;
const FULL_SIZE = 5000;
const sizeFor = (limit) => (limit <= STANDARD_SIZE ? STANDARD_SIZE : FULL_SIZE);

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : NaN; };
const utc = (s) => Date.parse(String(s).includes('T') ? String(s) : `${String(s).replace(' ', 'T')}Z`);
function localDateTimeToUtc(value, timeZone) {
  const raw=String(value);
  if(raw.includes('T') || /Z$|[+-]\d{2}:?\d{2}$/.test(raw)) return Date.parse(raw);
  const m=raw.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/);
  if(!m) return utc(raw);
  const naive=Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]),Number(m[4]),Number(m[5]),Number(m[6]||0));
  try {
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:timeZone||'US/Eastern',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(naive));
    const p=Object.fromEntries(parts.filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
    const represented=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
    return naive-(represented-naive);
  } catch { return utc(raw); }
}

/** Twelve Data lists newest first; candles are returned oldest first and timestamped at the bar open. */
export function parseTwelveData(payload) {
  if (!payload || payload.status === 'error' || !Array.isArray(payload.values)) {
    throw new Error(payload?.message ? `provider_error:${String(payload.message).slice(0, 160)}` : 'invalid_payload');
  }
  return payload.values.map((r) => ({ t: utc(r.datetime), o: num(r.open), h: num(r.high), l: num(r.low), c: num(r.close), v: Number.isFinite(num(r.volume)) ? num(r.volume) : 0 }))
    .sort((a, b) => a.t - b.t);
}

export function parseAlphaVantage(payload, interval) {
  const key = `Time Series FX (${FX_INTERVALS[interval].av})`;
  const series = payload?.[key];
  if (!series || typeof series !== 'object') {
    const note = payload?.Note || payload?.Information || payload?.['Error Message'];
    throw new Error(note ? `provider_error:${String(note).slice(0, 200)}` : 'invalid_payload');
  }
  const metadata=payload?.['Meta Data']||{};
  const timeZone=metadata['6. Time Zone']||metadata['5. Time Zone']||'US/Eastern';
  return Object.entries(series).map(([time, r]) => ({ t: localDateTimeToUtc(time,timeZone), o: num(r['1. open']), h: num(r['2. high']), l: num(r['3. low']), c: num(r['4. close']), v: 0 }))
    .sort((a, b) => a.t - b.t);
}

/** One HTTP GET. A dropped connection or a gateway error is retried once; timeouts and other statuses are not. */
async function getJson(url, fetchImpl) {
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, { signal: AbortSignal.timeout(8_000) });
    } catch (e) {
      if (attempt === 0 && !['AbortError', 'TimeoutError'].includes(e?.name)) continue;
      throw e;
    }
    if (attempt === 0 && [502, 503, 504].includes(response.status)) continue;
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = payload?.message ? `:${String(payload.message).slice(0, 120)}` : '';
      throw Object.assign(new Error(`http_${response.status}${detail}`), { httpStatus: response.status });
    }
    return payload;
  }
}

export const PROVIDERS = Object.freeze({
  twelve_data: {
    configured: (env) => Boolean(String(env?.TWELVE_DATA_API_KEY || env?.TWELVE_DATA_API || '').trim()),
    candles: async (env, pair, interval, size, { fetchImpl }) => {
      const url = 'https://api.twelvedata.com/time_series?' + new URLSearchParams({
        symbol: fxPairSpec(pair).twelve, interval: FX_INTERVALS[interval].twelve, outputsize: String(Math.min(size + 2, FULL_SIZE)), timezone: 'UTC',
        apikey: String(env.TWELVE_DATA_API_KEY || env.TWELVE_DATA_API).trim() });
      const payload = await getJson(url, fetchImpl);
      try { return parseTwelveData(payload); } catch (e) { throw Object.assign(e, { httpStatus: Number(payload?.code) || undefined }); }
    },
  },
  alpha_vantage: {
    configured: (env) => String(env?.ALPHAVANTAGE_FX_INTRADAY_PREMIUM || '').toLowerCase() === 'true' && Boolean(String(env?.ALPHAVANTAGE_API_KEY || '').trim()),
    candles: async (env, pair, interval, size, { fetchImpl }) => {
      const url = 'https://www.alphavantage.co/query?' + new URLSearchParams({
        function: 'FX_INTRADAY', from_symbol: fxPairSpec(pair).av[0], to_symbol: fxPairSpec(pair).av[1],
        interval: FX_INTERVALS[interval].av, outputsize: 'full', apikey: String(env.ALPHAVANTAGE_API_KEY).trim() });
      return parseAlphaVantage(await getJson(url, fetchImpl), interval).slice(-(size + 2));
    },
  },
  bitget_cfd: {
    configured: (env) => Boolean(bitgetCfdBase(env || {}) && env?.BITGET_API_KEY && env?.BITGET_SECRET_KEY && env?.BITGET_API_PASSPHRASE),
    candles: async (env, pair, interval, size, { fetchImpl, now }) => {
      // 5m bars are built from 1m pages, so fewer are requested to stay within the Worker subrequest limit.
      const wanted = interval === '5m' ? 100 : Math.min(size, 500);
      const result = await getBitgetCfdCandles(env, pair, interval, wanted, now, { fetchImpl });
      if (!result.ok) throw Object.assign(new Error(`provider_error:${result.error}`), { httpStatus: result.status });
      return result.candles;
    },
  },
});

export const providerOrder = (env) => {
  const wanted = String(env?.FX_PROVIDER_ORDER || '').split(',').map((s) => s.trim()).filter((s) => PROVIDERS[s]);
  return wanted.length ? wanted : Object.keys(PROVIDERS);
};

const cache = new Map();      // pair:interval -> { at, size, provider, candles }
const inflight = new Map();
const canUsePriceBasis = (entry, env) => Boolean(entry) && (entry.provider !== 'bitget_cfd' || String(env?.FX_ALLOW_CFD_PRICE_FALLBACK || '').toLowerCase() === 'true');   // pair:interval:size -> Promise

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
  return { ok: true, pair, interval, provider: entry.provider, priceBasis: entry.priceBasis || (entry.provider === 'bitget_cfd' ? 'venue_cfd' : 'spot_fx_reference'), candles, lastBarAt: candles[candles.length - 1].t, attempts, ...extra };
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
 * { ok:false, status:'data_unavailable', attempts, retryInMs? } listing why every provider was skipped or rejected.
 * `cached` marks a reused answer; `servedFromLastGood` marks one returned because every provider failed just now.
 */
export async function getFxCandles(env, requestedPair, interval, { limit = STANDARD_SIZE, fetchImpl = fetch, now = Date.now() } = {}) {
  const pair = canonicalFxPair(requestedPair);
  if (!pair) return { ok: false, status: 'unsupported_pair', attempts: [] };
  if (!FX_INTERVALS[interval]) return { ok: false, status: 'unsupported_interval', attempts: [] };
  const wanted = Math.min(Math.max(Math.trunc(Number(limit)) || STANDARD_SIZE, 1), FULL_SIZE);
  const size = sizeFor(wanted);
  const feedKey = `${pair}:${interval}`;
  const hit = cache.get(feedKey);
  if (canUsePriceBasis(hit, env) && hit.size >= size && isCurrent(hit, interval, now)) return answer(pair, interval, hit, wanted, [{ provider: hit.provider, status: 'cached' }], { cached: true });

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
  if (canUsePriceBasis(shared, env) && shared.size >= size && isCurrent(shared, interval, now) && validate(shared.candles, interval, now).ok) {
    cache.set(feedKey, shared);
    return { entry: shared, attempts: [{ provider: shared.provider, status: 'cached' }], cached: true };
  }
  for (const hold of holds) blockProvider(hold.provider, hold.reason, hold.until);

  const attempts = [];
  for (const name of rankProviders(providerOrder(env), env)) {
    const provider = PROVIDERS[name];
    if (!provider.configured(env)) { attempts.push({ provider: name, status: 'not_configured' }); continue; }
    if (name === 'bitget_cfd' && String(env?.FX_ALLOW_CFD_PRICE_FALLBACK || '').toLowerCase() !== 'true') {
      attempts.push({ provider: name, status: 'incompatible_price_basis', reason: 'venue_cfd_not_equivalent_to_spot_fx_reference' }); continue;
    }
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
      if (name !== 'bitget_cfd') {
        const parity = await compareSpotProviderCandles(env, pair, interval, name, closed, Number(env?.FX_MAX_PROVIDER_DIVERGENCE_BPS) || 25).catch(() => ({ok:true,compared:0}));
        if (!parity.ok) throw new Error(`rejected:provider_price_divergence_${parity.maxDifferenceBps.toFixed(2)}bps`);
      }
      recordSuccess(key);
      noteProviderResult(name, true, Date.now() - started, now);
      attempts.push({ provider: name, status: 'ok' });
      const entry = { at: now, size, provider: name, priceBasis: name === 'bitget_cfd' ? 'venue_cfd' : 'spot_fx_reference', candles: closed.slice(-size) };
      cache.set(feedKey, entry);
      await persistCandleObservations(env, pair, interval, name, closed, now).catch(() => 0);
      await saveCandles(env, pair, interval, entry);
      return { entry, attempts };
    } catch (e) {
      await recordProviderFailure(env, name, pair, interval, now).catch(() => false);
      const full = redact(e?.message || e, env);
      const failure = classifyFailure(full, e?.httpStatus, now);
      // Quota and key problems hold the whole provider already; only feed-level failures lower its health score.
      // A pair the provider does not list says nothing about the provider's health either.
      if (failure.scope === 'feed') noteProviderResult(name, false, null, now);
      const reason = full.slice(0, 100);
      let retryInMs;
      if (failure.scope === 'provider') {
        blockProvider(name, failure.kind, failure.until);
        await saveHold(env, name, failure.kind, failure.until);
        retryInMs = failure.until - now;
      } else if (failure.scope === 'symbol') {
        // This provider does not serve this pair (unlisted, or not on the plan): hold only that feed and try the next provider.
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

  // Every provider failed: an earlier answer is still usable if it passes the same validation now.
  const previous = [cache.get(feedKey), shared].filter((e) => canUsePriceBasis(e, env) && validate(e.candles, interval, now).ok)
    .sort((a, b) => b.candles[b.candles.length - 1].t - a.candles[a.candles.length - 1].t)[0];
  if (previous) return { entry: previous, attempts, servedFromLastGood: true };
  const waits = attempts.map((a) => a.retryInMs).filter((ms) => ms > 0);
  return { entry: null, attempts, ...(waits.length ? { retryInMs: Math.min(...waits) } : {}) };
}

export const resetFxFeed = () => { cache.clear(); inflight.clear(); resetProviderPolicy(); resetProviderHealth(); };

/**
 * What the rate feeds look like right now, without making any request: which providers have keys, which providers are held
 * and which feeds are cooling down, and the newest validated answer per pair. Used by /api/market/feeds.
 */
export async function fxFeedHealthShared(env, now = Date.now()) {
  for (const hold of await loadHolds(env, now)) blockProvider(hold.provider, hold.reason, hold.until);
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
    providers,
    cooling: snapshot(now).filter((f) => f.key.startsWith('fx:') && f.retryInMs > 0),
    lastGood: [...cache.entries()].map(([key, v]) => ({ feed: key, provider: v.provider, lastBarAt: v.candles[v.candles.length - 1].t, answeredAgoMs: now - v.at })),
    anyProviderConfigured: providers.some((p) => p.configured),
  };
}
export { INTERVAL_MS };
