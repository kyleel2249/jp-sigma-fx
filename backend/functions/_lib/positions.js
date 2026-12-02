// Pure normalisers for open-position payloads (Bybit v5 position/list, Bitget v2 all-position).

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const positive = (v) => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};

export function normalizeBybitPositions(body) {
  if (!body || body.retCode !== 0 || !Array.isArray(body.result?.list)) return null;
  const out = [];
  for (const p of body.result.list) {
    const size = num(p?.size);
    if (!p?.symbol || !(size > 0) || (p.side !== 'Buy' && p.side !== 'Sell')) continue;
    out.push({
      symbol: String(p.symbol),
      side: p.side === 'Buy' ? 'LONG' : 'SHORT',
      size,
      entryPrice: num(p.avgPrice) ?? 0,
      markPrice: num(p.markPrice),
      stopLoss: positive(p.stopLoss),
      takeProfit: positive(p.takeProfit),
      unrealizedPnl: num(p.unrealisedPnl),
      leverage: num(p.leverage),
      notionalUsd: num(p.positionValue) ?? size * (num(p.markPrice) ?? 0),
    });
  }
  return out;
}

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
      notionalUsd: size * (mark ?? num(p.openPriceAvg) ?? 0),
    });
  }
  return out;
}
