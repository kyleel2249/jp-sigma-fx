// Pure normaliser for open-position payloads (Bitget v2 all-position).

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const positive = (v) => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};

export function normalizeBitgetPositions(body) {
  if (!body || body.code !== '00000' || !Array.isArray(body.data)) return null;
  const out = [];
  for (const p of body.data) {
    const size = num(p?.total);
    if (!p?.symbol || !(size > 0) || (p.holdSide !== 'long' && p.holdSide !== 'short')) continue;
    const mark = num(p.markPrice);
    out.push({
      symbol: String(p.symbol),
      side: p.holdSide === 'long' ? 'LONG' : 'SHORT',
      size,
      entryPrice: num(p.openPriceAvg) ?? 0,
      markPrice: mark,
      stopLoss: positive(p.stopLoss),
      takeProfit: positive(p.takeProfit),
      unrealizedPnl: num(p.unrealizedPL),
      leverage: num(p.leverage),
      marginUsd: positive(p.marginSize),
      paidFeeUsd: num(p.deductedFee || undefined),
      fundingUsd: num(p.totalFee || undefined),
      liquidationPrice: positive(p.liquidationPrice),
      notionalUsd: size * (mark ?? num(p.openPriceAvg) ?? 0),
    });
  }
  return out;
}
