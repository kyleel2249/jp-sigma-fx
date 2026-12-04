import { bitgetHeaders } from './sign.js';

export const MARKET_SUFFIX = 'm';
const PLACE = '/api/v2/mix/order/place-order';
const CANCEL = '/api/v2/mix/order/cancel-order';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long a post-only entry may rest. Off unless MAKER_FIRST_MS is set; capped to keep the request short. */
export function makerWaitMs(env) {
  const ms = Number(env?.MAKER_FIRST_MS || 0);
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 8000) : 0;
}

/**
 * Rests a post-only order at the touch, waits, then cancels.
 * Returns { outcome: 'filled', orderId }, 'fallback' (provably nothing filled), 'skipped' (nothing sent) or 'unknown'.
 */
export async function tryMakerEntry({ base, credentials, orderBody, symbol, long, pricePlace, waitMs, fetchImpl = fetch, wait = sleep }) {
  const tickerResponse = await fetchImpl(`${base}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`);
  const ticker = await tickerResponse.json().catch(() => null);
  const row = Array.isArray(ticker?.data) ? ticker.data[0] : ticker?.data;
  const touch = Number(long ? row?.bidPr : row?.askPr);
  if (!(touch > 0) || orderBody.clientOid.length >= 50) return { outcome: 'skipped' };

  const post = async (path, payload) => {
    const body = JSON.stringify(payload);
    const headers = await bitgetHeaders({ ...credentials, requestPath: path, body });
    const response = await fetchImpl(`${base}${path}`, { method: 'POST', headers, body });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const detail = async () => {
    const path = `/api/v2/mix/order/detail?symbol=${symbol}&productType=USDT-FUTURES&clientOid=${orderBody.clientOid}`;
    const headers = await bitgetHeaders({ ...credentials, method: 'GET', requestPath: path });
    const response = await fetchImpl(`${base}${path}`, { headers });
    const data = await response.json().catch(() => null);
    return data?.code === '00000' && data.data ? data.data : null;
  };

  try {
    const placed = await post(PLACE, { ...orderBody, orderType: 'limit', force: 'post_only', price: touch.toFixed(pricePlace) });
    if (!placed.data || placed.status >= 500) return { outcome: 'unknown' };
    if (placed.data.code !== '00000') return { outcome: 'fallback' };
    for (let waited = 0; waited < waitMs; waited += 1000) {
      await wait(1000);
      const d = await detail();
      if (d?.state === 'filled') return { outcome: 'filled', orderId: d.orderId };
    }
    await post(CANCEL, { productType: 'USDT-FUTURES', symbol, marginCoin: 'USDT', clientOid: orderBody.clientOid });
    const last = await detail();
    if (!last) return { outcome: 'unknown' };
    const state = String(last.state || '');
    if (state === 'filled' || (state.startsWith('cancel') && Number(last.baseVolume) > 0)) return { outcome: 'filled', orderId: last.orderId };
    return state.startsWith('cancel') ? { outcome: 'fallback' } : { outcome: 'unknown' };
  } catch {
    return { outcome: 'unknown' };
  }
}
