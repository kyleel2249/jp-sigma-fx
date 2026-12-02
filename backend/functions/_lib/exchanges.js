// Public market data normalisation for Bybit (v5) and Bitget (v2 mixed/futures).
const SYMBOL_RE = /^[A-Z0-9]{3,20}$/;
export const isValidSymbol = (s) => typeof s === 'string' && SYMBOL_RE.test(s);

const BYBIT_INTERVALS = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D' };
const BITGET_INTERVALS = { '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
export const supportedIntervals = Object.keys(BYBIT_INTERVALS);

const validCandle = (c) => c && c.t !== null && c.t > 0 && c.o !== null && c.h !== null && c.l !== null && c.c !== null && c.v !== null &&
  c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0 && c.v >= 0 &&
  c.h >= Math.max(c.o, c.c, c.l) && c.l <= Math.min(c.o, c.c, c.h);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function bybitTickersUrl(base = 'https://api.bybit.com') {
  return `${base}/v5/market/tickers?category=linear`;
}
export function bybitKlinesUrl({ symbol, interval, limit }, base = 'https://api.bybit.com') {
  return `${base}/v5/market/kline?category=linear&symbol=${symbol}&interval=${BYBIT_INTERVALS[interval]}&limit=${limit}`;
}
export function bitgetTickersUrl() {
  return 'https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES';
}
export function bitgetKlinesUrl({ symbol, interval, limit }) {
  return `https://api.bitget.com/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${BITGET_INTERVALS[interval]}&limit=${limit}`;
}

export function normalizeBybitTickers(body) {
  if (!body || body.retCode !== 0 || !body.result || !Array.isArray(body.result.list)) return null;
  return body.result.list
    .map((t) => ({
      symbol: t.symbol,
      last: num(t.lastPrice),
      change24hPct: num(t.price24hPcnt) === null ? null : num(t.price24hPcnt) * 100,
      fundingRate: num(t.fundingRate),
      volume24h: num(t.volume24h),
    }))
    .filter((t) => t.symbol && t.last !== null && t.last > 0);
}

export function normalizeBitgetTickers(body) {
  if (!body || body.code !== '00000' || !Array.isArray(body.data)) return null;
  return body.data
    .map((t) => ({
      symbol: t.symbol,
      last: num(t.lastPr),
      change24hPct: num(t.change24h) === null ? null : num(t.change24h) * 100,
      fundingRate: num(t.fundingRate),
      volume24h: num(t.baseVolume),
    }))
    .filter((t) => t.symbol && t.last !== null);
}

/** Bybit returns newest-first arrays [startMs, o, h, l, c, vol, turnover]; output is ascending. */
export function normalizeBybitKlines(body) {
  if (!body || body.retCode !== 0 || !body.result || !Array.isArray(body.result.list)) return null;
  return body.result.list
    .map((r) => ({ t: num(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
    .filter(validCandle)
    .sort((a, b) => a.t - b.t);
}

/** Bitget returns arrays [ts, o, h, l, c, baseVol, quoteVol]. */
export function normalizeBitgetKlines(body) {
  if (!body || body.code !== '00000' || !Array.isArray(body.data)) return null;
  return body.data
    .map((r) => ({ t: num(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
    .filter((c) => Object.values(c).every((x) => x !== null))
    .sort((a, b) => a.t - b.t);
}

// ---- Order book (public depth) ----
export function bybitOrderbookUrl({ symbol, limit }, base = 'https://api.bybit.com') {
  return `${base}/v5/market/orderbook?category=linear&symbol=${symbol}&limit=${limit}`;
}
export function bitgetOrderbookUrl({ symbol, limit }) {
  return `https://api.bitget.com/api/v2/mix/market/merge-depth?symbol=${symbol}&productType=USDT-FUTURES&limit=${limit}`;
}

const normaliseLevels = (rows) => {
  if (!Array.isArray(rows)) return null;
  const out = rows
    .map((r) => ({ p: num(r && r[0]), q: num(r && r[1]) }))
    .filter((l) => l.p !== null && l.q !== null && l.p > 0 && l.q >= 0);
  return out;
};

/** Bybit v5 orderbook: result.b = bids (best first), result.a = asks (best first); entries are [price, size]. */
export function normalizeBybitOrderbook(body) {
  if (!body || body.retCode !== 0 || !body.result) return null;
  const bids = normaliseLevels(body.result.b);
  const asks = normaliseLevels(body.result.a);
  if (!bids || !asks) return null;
  return { bids, asks };
}

/** Bitget v2 merge-depth: data.bids / data.asks, entries are [price, size]. */
export function normalizeBitgetOrderbook(body) {
  if (!body || body.code !== '00000' || !body.data) return null;
  const bids = normaliseLevels(body.data.bids);
  const asks = normaliseLevels(body.data.asks);
  if (!bids || !asks) return null;
  return { bids, asks };
}
