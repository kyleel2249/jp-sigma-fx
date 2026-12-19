// Live list of forex futures Bitget actually offers, with contract limits. Public market data only.
import { bitgetFetch } from '../../_lib/bitget.js';
import { isForexCurrencyPairContract } from '../../_lib/forex-policy.js';

const NOT_CURRENCY = new Set(['XAU', 'XAG', 'XPT', 'XPD', 'XDR', 'XTS', 'XXX']);

export function isFiatPairContract(symbol) {
  const match = /^([A-Z]{3})([A-Z]{3})USDT$/.exec(String(symbol || ''));
  if (!match || match[1] === match[2]) return false;
  const known = new Set(Intl.supportedValuesOf('currency'));
  return [match[1], match[2]].every((code) => known.has(code) && !NOT_CURRENCY.has(code));
}

export async function onRequestGet({ env, fetchImpl = fetch }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'cache-control': status === 200 ? 'public, max-age=60' : 'no-store', 'access-control-allow-origin': '*' },
  });
  try {
    const response = await bitgetFetch(env, fetchImpl)('https://api.bitget.com/api/v3/market/instruments?category=USDT-FUTURES');
    const payload = await response.json();
    if (!response.ok || payload.code !== '00000' || !Array.isArray(payload.data)) return json({ ok: false, error: 'instruments_unavailable' }, 502);
    const pairs = payload.data.filter((i) => String(i.symbol || '').toUpperCase() === 'GBPUSDUSDT' && isFiatPairContract(i.symbol)).map((i) => ({
      symbol: i.symbol,
      status: i.status,
      // orderable: listed, online and accepted by the order route's forex filter.
      orderable: i.status === 'online' && isForexCurrencyPairContract(i.symbol),
      minOrderQty: i.minOrderQty,
      quantityStep: i.quantityMultiplier,
      minOrderAmount: i.minOrderAmount,
      maxLeverage: i.maxLeverage,
    })).sort((a, b) => a.symbol.localeCompare(b.symbol));
    return json({ ok: true, count: pairs.length, pairs });
  } catch {
    return json({ ok: false, error: 'instruments_unavailable' }, 502);
  }
}
