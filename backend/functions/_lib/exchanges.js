// Public market data normalisation for Bybit (v5) and Bitget (v2 mixed/futures).
const SYMBOL_RE = /^[A-Z0-9]{3,20}$/;
export const isValidSymbol = (s) => typeof s === 'string' && SYMBOL_RE.test(s);

const BYBIT_INTERVALS = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D' };
const BITGET_INTERVALS = { '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '4h': '4H', '1d': '1D' };
export const supportedIntervals = Object.keys(BYBIT_INTERVALS);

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
    .filter((t) => t.symbol && t.last !== null);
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
    .filter((c) => Object.values(c).every((x) => x !== null))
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
