// Public Bitget quotes for the Demo book. No credentials; a quote that cannot be read is null, never invented.
const BASE = 'https://api.bitget.com';

export async function fetchDemoQuote(symbol, fetchImpl = fetch) {
  try {
    const url = `${BASE}/api/v2/mix/market/ticker?productType=USDT-FUTURES&symbol=${encodeURIComponent(symbol)}`;
    const response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    const payload = await response.json().catch(() => null);
    const row = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;
    if (!response.ok || payload?.code !== '00000' || !row) return null;
    const quote = { bid: Number(row.bidPr), ask: Number(row.askPr), observedAtMs: Number(row.ts || payload.requestTime) };
    return Number.isFinite(quote.observedAtMs) ? quote : null;
  } catch { return null; }
}

/** One quote per distinct symbol of the given positions. */
export async function fetchDemoQuotes(positions, fetchImpl = fetch) {
  const symbols = [...new Set(positions.map((p) => p.symbol))];
  const quotes = await Promise.all(symbols.map((s) => fetchDemoQuote(s, fetchImpl)));
  return new Map(symbols.map((s, i) => [s, quotes[i]]));
}
