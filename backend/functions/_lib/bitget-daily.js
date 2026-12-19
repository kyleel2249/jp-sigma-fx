// Daily GBPUSDUSDT closes for research, read live from the same Bitget USDT-FUTURES contract that drives strategy and
// execution. Nothing here is stored and nothing here can open, size or approve an order. There is no third-party
// reference-rate fallback: if Bitget is unavailable or its candles fail validation the caller gets data_unavailable.
import { closedCandles, validateCandles } from './feed-validation.js';
import { bitgetFetch } from './bitget.js';
import { bitgetKlinesUrl, normalizeBitgetKlines } from './exchanges.js';

export const DAILY_SYMBOL = 'GBPUSDUSDT';
export const DAILY_PROVIDER = 'bitget_usdt_futures';
export const DAILY_PAIR = 'GBPUSD';
export const DAILY_MAX_LIMIT = 1000;
export const DAILY_MIN_BARS = 2;
const isoDate = (t) => new Date(t).toISOString().slice(0, 10);

/** Canonical pair for the research routes: GBPUSD or its USDT contract name. Anything else is unsupported. */
export function canonicalDailyPair(input) {
  const s = String(input ?? 'GBPUSD').trim().toUpperCase().replace('/', '').replace(/USDT$/, '');
  return s === DAILY_PAIR ? DAILY_PAIR : null;
}

/**
 * Closed, validated daily candles from Bitget. Returns { ok, rows:[{date,t,open,high,low,close,volume}] } oldest first, or
 * { ok:false, status, reason } so a data problem is never reported as "no opportunity".
 */
export async function loadBitgetDaily(env, { limit = DAILY_MAX_LIMIT, now = Date.now(), fetchImpl = fetch } = {}) {
  const wanted = Math.min(DAILY_MAX_LIMIT, Math.max(DAILY_MIN_BARS, Math.trunc(Number(limit)) || DAILY_MAX_LIMIT));
  try {
    const response = await bitgetFetch(env, fetchImpl)(bitgetKlinesUrl({ symbol: DAILY_SYMBOL, interval: '1d', limit: wanted }));
    if (!response.ok) return { ok: false, status: 'data_unavailable', reason: `bitget_http_${response.status}` };
    const payload = await response.json().catch(() => null);
    const raw = normalizeBitgetKlines(payload);
    if (!raw) return { ok: false, status: 'data_unavailable', reason: 'bitget_invalid_candle_payload' };
    const candles = closedCandles(raw, '1d', now);
    const verdict = validateCandles(candles, { interval: '1d', minBars: DAILY_MIN_BARS, now });
    if (!verdict.ok) return { ok: false, status: 'data_unavailable', reason: `bitget_candles_rejected:${verdict.reason}` };
    const rows = candles.map((c) => ({ date: isoDate(c.t), t: c.t, open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v }));
    return { ok: true, provider: DAILY_PROVIDER, symbol: DAILY_SYMBOL, rows };
  } catch (error) {
    return { ok: false, status: 'data_unavailable', reason: String(error?.message || error).slice(0, 120) };
  }
}
