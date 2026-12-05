// Pure normalisers for exchange contract lists (USDT-margined perpetuals only). No network access here so they unit test cleanly.

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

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
