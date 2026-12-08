// Currency and spot-gold rates for the Gold cross agents. Bitget does not list FX or XAUUSD perpetuals, so these rates
// come from approved external providers, tried in order, every answer validated before it is returned.
//
//   1. Twelve Data  (TWELVE_DATA_API_KEY)  primary
//   2. Alpha Vantage (ALPHAVANTAGE_API_KEY) fallback; FX_INTRADAY needs a plan that includes it
//
// A provider without a key is `not_configured` (skipped, not an error). A failing provider is put on cooldown so it is not
// hammered. When nothing valid is available the answer is `data_unavailable`: a DATA state that agents must treat as
// "cannot decide", never as "no opportunity".
import { closedCandles, validateCandles, INTERVAL_MS } from './feed-validation.js';
import { cooldown, recordFailure, recordSuccess, shouldReport, snapshot } from './feed-breaker.js';
import { log } from './http.js';

export const FX_PAIRS = Object.freeze({
  AUDUSD: { twelve: 'AUD/USD', av: ['AUD', 'USD'] },
  EURUSD: { twelve: 'EUR/USD', av: ['EUR', 'USD'] },
  GBPUSD: { twelve: 'GBP/USD', av: ['GBP', 'USD'] },
  NZDUSD: { twelve: 'NZD/USD', av: ['NZD', 'USD'] },
  USDCAD: { twelve: 'USD/CAD', av: ['USD', 'CAD'] },
  USDCHF: { twelve: 'USD/CHF', av: ['USD', 'CHF'] },
  USDJPY: { twelve: 'USD/JPY', av: ['USD', 'JPY'] },
  GBPJPY: { twelve: 'GBP/JPY', av: ['GBP', 'JPY'] },
  EURGBP: { twelve: 'EUR/GBP', av: ['EUR', 'GBP'] },
  EURJPY: { twelve: 'EUR/JPY', av: ['EUR', 'JPY'] },
  XAUUSD: { twelve: 'XAU/USD', av: ['XAU', 'USD'] },
});
export const FX_INTERVALS = Object.freeze({ '5m': { twelve: '5min', av: '5min' }, '15m': { twelve: '15min', av: '15min' }, '1h': { twelve: '1h', av: '60min' } });
// H4 candles are aggregated from validated closed H1 candles by the consuming strategy.
export const MIN_BARS = Object.freeze({ '5m': 80, '15m': 40, '1h': 60 });

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : NaN; };
const utc = (s) => Date.parse(String(s).includes('T') ? String(s) : `${String(s).replace(' ', 'T')}Z`);

/** Twelve Data lists newest first; candles are returned oldest first and timestamped at the bar open. */
export function parseTwelveData(payload) {
  if (!payload || payload.status === 'error' || !Array.isArray(payload.values)) {
    throw new Error(payload?.message ? `provider_error:${String(payload.message).slice(0, 80)}` : 'invalid_payload');
  }
  return payload.values.map((r) => ({ t: utc(r.datetime), o: num(r.open), h: num(r.high), l: num(r.low), c: num(r.close), v: Number.isFinite(num(r.volume)) ? num(r.volume) : 0 }))
    .sort((a, b) => a.t - b.t);
}

export function parseAlphaVantage(payload, interval) {
  const key = `Time Series FX (${FX_INTERVALS[interval].av})`;
  const series = payload?.[key];
  if (!series || typeof series !== 'object') {
    const note = payload?.Note || payload?.Information || payload?.['Error Message'];
    throw new Error(note ? `provider_error:${String(note).slice(0, 80)}` : 'invalid_payload');
  }
  return Object.entries(series).map(([time, r]) => ({ t: utc(time), o: num(r['1. open']), h: num(r['2. high']), l: num(r['3. low']), c: num(r['4. close']), v: 0 }))
    .sort((a, b) => a.t - b.t);
}

export const PROVIDERS = Object.freeze({
  twelve_data: {
    configured: (env) => Boolean(String(env?.TWELVE_DATA_API_KEY || env?.TWELVE_DATA_API || '').trim()),
    url: (env, pair, interval, limit) => 'https://api.twelvedata.com/time_series?' + new URLSearchParams({
      symbol: FX_PAIRS[pair].twelve, interval: FX_INTERVALS[interval].twelve, outputsize: String(limit), timezone: 'UTC',
      apikey: env.TWELVE_DATA_API_KEY || env.TWELVE_DATA_API }),
    parse: (payload) => parseTwelveData(payload),
  },
  alpha_vantage: {
    configured: (env) => Boolean(String(env?.ALPHAVANTAGE_API_KEY || '').trim()),
    url: (env, pair, interval) => 'https://www.alphavantage.co/query?' + new URLSearchParams({
      function: 'FX_INTRADAY', from_symbol: FX_PAIRS[pair].av[0], to_symbol: FX_PAIRS[pair].av[1],
      interval: FX_INTERVALS[interval].av, outputsize: 'full', apikey: env.ALPHAVANTAGE_API_KEY }),
    parse: (payload, interval) => parseAlphaVantage(payload, interval),
  },
});

export const providerOrder = (env) => {
  const wanted = String(env?.FX_PROVIDER_ORDER || '').split(',').map((s) => s.trim()).filter((s) => PROVIDERS[s]);
  return wanted.length ? wanted : Object.keys(PROVIDERS);
};

const cache = new Map();      // key -> { at, value }
const inflight = new Map();   // key -> Promise
const CACHE_MS = { '5m': 20_000, '15m': 60_000, '1h': 180_000 };

/**
 * Returns { ok:true, provider, candles, attempts } with closed, validated candles, or
 * { ok:false, status:'data_unavailable', attempts } listing why every provider was skipped or rejected.
 */
export async function getFxCandles(env, pair, interval, { limit = 400, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!FX_PAIRS[pair]) return { ok: false, status: 'unsupported_pair', attempts: [] };
  if (!FX_INTERVALS[interval]) return { ok: false, status: 'unsupported_interval', attempts: [] };
  const cacheKey = `${pair}:${interval}:${limit}`;
  const hit = cache.get(cacheKey);
  if (hit && now - hit.at < CACHE_MS[interval]) return { ...hit.value, cached: true };
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);   // concurrent callers share one upstream request
  const run = (async () => {
    const attempts = [];
    for (const name of providerOrder(env)) {
      const provider = PROVIDERS[name];
      if (!provider.configured(env)) { attempts.push({ provider: name, status: 'not_configured' }); continue; }
      const key = `fx:${name}:${cacheKey}`;
      const wait = cooldown(key, now);
      if (wait) { attempts.push({ provider: name, status: 'cooling_down', reason: wait.reason, retryInMs: wait.retryInMs }); continue; }
      try {
        const response = await fetchImpl(provider.url(env, pair, interval, limit), { signal: AbortSignal.timeout(8_000) });
        if (!response.ok) throw new Error(`http_${response.status}`);
        const closed = closedCandles(provider.parse(await response.json(), interval), interval, now);
        const verdict = validateCandles(closed, { interval, minBars: MIN_BARS[interval], now });
        if (!verdict.ok) throw new Error(`rejected:${verdict.reason}`);
        recordSuccess(key);
        attempts.push({ provider: name, status: 'ok' });
        const value = { ok: true, pair, interval, provider: name, candles: closed, lastBarAt: verdict.lastBarAt, attempts };
        cache.set(cacheKey, { at: now, value });
        return value;
      } catch (e) {
        const reason = String(e?.message || e).slice(0, 100);
        recordFailure(key, reason, now);
        const r = shouldReport(key, now);
        if (r.report) log('fx_feed_provider_failed', { provider: name, pair, interval, reason, repeatsSuppressed: r.suppressed });
        attempts.push({ provider: name, status: 'failed', reason });
      }
    }
    return { ok: false, status: 'data_unavailable', pair, interval, attempts };
  })().finally(() => inflight.delete(cacheKey));
  inflight.set(cacheKey, run);
  return run;
}

export const resetFxFeed = () => { cache.clear(); inflight.clear(); };

/**
 * What the rate feeds look like right now, without making any request: which providers have keys, which feeds are cooling
 * down and why, and the newest validated answer per pair. Used by /api/market/feeds.
 */
export function fxFeedHealth(env, now = Date.now()) {
  return {
    providers: providerOrder(env).map((name) => ({ name, configured: PROVIDERS[name].configured(env) })),
    cooling: snapshot(now).filter((f) => f.key.startsWith('fx:') && f.retryInMs > 0),
    lastGood: [...cache.entries()].map(([key, v]) => ({ feed: key, provider: v.value.provider, lastBarAt: v.value.lastBarAt, answeredAgoMs: now - v.at })),
    anyProviderConfigured: providerOrder(env).some((name) => PROVIDERS[name].configured(env)),
  };
}
export { INTERVAL_MS };
