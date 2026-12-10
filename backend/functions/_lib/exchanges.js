// Public market data normalisation for Bitget (v2 USDT futures).
const SYMBOL_RE = /^[A-Z0-9]{3,20}$/;
export const isValidSymbol = (s) => typeof s === 'string' && SYMBOL_RE.test(s);

const BITGET_INTERVALS = { '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
export const supportedIntervals = Object.keys(BITGET_INTERVALS);

const validCandle = (c) => c && c.t !== null && c.t > 0 && c.o !== null && c.h !== null && c.l !== null && c.c !== null && c.v !== null &&
  c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0 && c.v >= 0 &&
  c.h >= Math.max(c.o, c.c, c.l) && c.l <= Math.min(c.o, c.c, c.h);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function bitgetTickersUrl() {
  return 'https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES';
}
/** Candles that opened before `endTime`; Bitget serves at most 200 per history request. */
export function bitgetHistoryKlinesUrl({ symbol, interval, limit, endTime }) {
  return `https://api.bitget.com/api/v2/mix/market/history-candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${BITGET_INTERVALS[interval]}&endTime=${endTime}&limit=${Math.min(limit, 200)}`;
}
export function bitgetKlinesUrl({ symbol, interval, limit }) {
  return `https://api.bitget.com/api/v2/mix/market/candles?symbol=${symbol}&productType=USDT-FUTURES&granularity=${BITGET_INTERVALS[interval]}&limit=${limit}`;
}

export function normalizeBitgetTickers(body) {
  if (!body || body.code !== '00000' || !Array.isArray(body.data)) return null;
  return body.data
    .map((t) => ({
      symbol: t.symbol,
      last: num(t.lastPr),
      change24hPct: num(t.change24h) === null ? null : num(t.change24h) * 100,
      fundingRate: num(t.fundingRate),
      indexPrice: num(t.indexPrice),
      volume24h: num(t.baseVolume),
    }))
    .filter((t) => t.symbol && t.last !== null && t.last > 0);
}

/** Bitget returns arrays [ts, o, h, l, c, baseVol, quoteVol]. */
export function normalizeBitgetKlines(body) {
  if (!body || body.code !== '00000' || !Array.isArray(body.data)) return null;
  return body.data
    .map((r) => ({ t: num(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
    .filter(validCandle)
    .sort((a, b) => a.t - b.t);
}

// ---- Order book (public depth) ----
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

/** Bitget v2 merge-depth: data.bids / data.asks, entries are [price, size]. */
export function normalizeBitgetOrderbook(body) {
  if (!body || body.code !== '00000' || !body.data) return null;
  const bids = normaliseLevels(body.data.bids);
  const asks = normaliseLevels(body.data.asks);
  if (!bids || !asks) return null;
  return { bids, asks };
}
