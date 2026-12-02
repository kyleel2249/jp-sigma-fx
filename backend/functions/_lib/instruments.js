// Pure normalisers for exchange contract lists (USDT-margined perpetuals only). No network access here so they unit test cleanly.

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Bybit v5 /market/instruments-info?category=linear -> { instruments, nextCursor } or null when the payload is unusable. */
export function normalizeBybitInstruments(body) {
  if (!body || body.retCode !== 0 || !Array.isArray(body.result?.list)) return null;
  const instruments = [];
  for (const i of body.result.list) {
    if (!i || i.status !== 'Trading' || i.contractType !== 'LinearPerpetual' || i.quoteCoin !== 'USDT') continue;
    const tickSize = num(i.priceFilter?.tickSize);
    const qtyStep = num(i.lotSizeFilter?.qtyStep);
    if (!i.symbol || !(tickSize > 0) || !(qtyStep > 0)) continue;
    instruments.push({
      symbol: String(i.symbol),
      base: String(i.baseCoin || ''),
      quote: 'USDT',
      tickSize,
      qtyStep,
      minQty: num(i.lotSizeFilter?.minOrderQty) ?? 0,
      maxMarketQty: num(i.lotSizeFilter?.maxMktOrderQty) ?? 0,
      minNotionalUsd: num(i.lotSizeFilter?.minNotionalValue) ?? 0,
      maxLeverage: num(i.leverageFilter?.maxLeverage) ?? 0,
      contractSize: 1,
    });
  }
  const cursor = body.result.nextPageCursor;
  return { instruments, nextCursor: cursor ? String(cursor) : null };
}

/** Bitget v2 /mix/market/contracts?productType=USDT-FUTURES -> { instruments } or null. */
export function normalizeBitgetInstruments(body) {
  if (!body || body.code !== '00000' || !Array.isArray(body.data)) return null;
  const instruments = [];
  for (const i of body.data) {
    if (!i || i.symbolStatus !== 'normal' || (i.symbolType && i.symbolType !== 'perpetual')) continue;
    const pricePlace = Number(i.pricePlace);
    const endStep = num(i.priceEndStep) ?? 1;
    const volumePlace = Number(i.volumePlace);
    if (!i.symbol || !Number.isInteger(pricePlace) || pricePlace < 0 || pricePlace > 12) continue;
    const tickSize = endStep / 10 ** pricePlace;
    const multiplier = num(i.sizeMultiplier);
    const qtyStep = multiplier > 0 ? multiplier : (Number.isInteger(volumePlace) && volumePlace >= 0 ? 10 ** -volumePlace : null);
    if (!(tickSize > 0) || !(qtyStep > 0)) continue;
    instruments.push({
      symbol: String(i.symbol),
      base: String(i.baseCoin || ''),
      quote: String(i.quoteCoin || 'USDT'),
      tickSize,
      qtyStep,
      minQty: num(i.minTradeNum) ?? 0,
      maxMarketQty: num(i.maxMarketOrderQty) ?? 0,
      minNotionalUsd: num(i.minTradeUSDT) ?? 0,
      maxLeverage: num(i.maxLever) ?? 0,
      contractSize: multiplier ?? 1,
    });
  }
  return { instruments, nextCursor: null };
}
