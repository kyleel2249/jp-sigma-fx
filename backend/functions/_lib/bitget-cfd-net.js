import { bitgetCfdRequest, normaliseCfdInstrument } from './bitget-cfd.js';
import { listCfdPositions } from './bitget-cfd-positions.js';

/** Mirrors TakeProfitLadder.ROUND_TRIP_PCT in the app: fees 0.12 + slippage 0.05 + spread 0.02 + funding buffer 0.01 (percent of notional). */
export const CFD_ROUND_TRIP_COST_PCT = 0.20;
/** Mirrors NetProfitTpsl.MIN_TP_PCT in the app: break-even 0.23 + 0.10 gap. No take-profit may sit closer to the entry than this. */
export const CFD_MIN_NET_TP_PCT = 0.33;

/** The smallest take-profit distance (percent) a CFD order may carry. The environment may raise it, never lower it. */
export function minNetTakeProfitPercent(env = {}) {
  const configured = Number(env.FX_CFD_MIN_NET_TP_PCT);
  return Number.isFinite(configured) && configured >= CFD_MIN_NET_TP_PCT ? configured : CFD_MIN_NET_TP_PCT;
}

/**
 * Adds the net result to one normalised position. Gross is Bitget's own unrealised P&L; costs are an estimate (round-trip
 * fees, slippage and spread as a percent of notional, plus any accrued interest taken as a cost). Net = gross - costs.
 * Figures are null when the instrument's contract data is missing: nothing is guessed.
 */
export function netProfitView(position, instrument, roundTripPct = CFD_ROUND_TRIP_COST_PCT) {
  const contract = Number(instrument?.contractSize);
  const rate = Number(instrument?.exchangeRate);
  const base = { ...position, lossSideStop: position.stopLoss !== null };
  if (!(contract > 0 && rate > 0 && position.openPrice > 0)) {
    return { ...base, notionalUsd: null, grossUsd: position.unrealizedPnl, costsUsd: null, netUsd: null, netAtTakeProfitUsd: null, takeProfitInNetProfit: null };
  }
  const direction = position.side === 'LONG' ? 1 : -1;
  const notionalUsd = position.qty * contract * position.openPrice * rate;
  const costsUsd = notionalUsd * roundTripPct / 100 + Math.abs(position.interest ?? 0);
  const grossUsd = position.unrealizedPnl;
  const netAtTakeProfitUsd = position.takeProfit === null ? null
    : direction * (position.takeProfit - position.openPrice) * position.qty * contract * rate - costsUsd;
  return {
    ...base, notionalUsd, grossUsd, costsUsd,
    netUsd: grossUsd === null ? null : grossUsd - costsUsd,
    netAtTakeProfitUsd,
    takeProfitInNetProfit: netAtTakeProfitUsd === null ? null : netAtTakeProfitUsd > 0,
  };
}

/**
 * Portfolio view of the open positions: total net result and what needs attention. A position whose net is unknown is counted
 * separately and never treated as zero.
 */
export function summariseCfdPositions(positions) {
  let netUsd = 0;
  let netKnown = 0;
  for (const p of positions) {
    if (typeof p.netUsd === 'number' && Number.isFinite(p.netUsd)) { netUsd += p.netUsd; netKnown += 1; }
  }
  return {
    count: positions.length,
    netUsd: netKnown > 0 ? netUsd : null,
    netUnknown: positions.length - netKnown,
    withLossSideStop: positions.filter((p) => p.lossSideStop).length,
    withoutTakeProfit: positions.filter((p) => p.takeProfit === null).length,
    takeProfitNotInNetProfit: positions.filter((p) => p.takeProfitInNetProfit === false).length,
  };
}

/** Open CFD positions with their net result. If the instrument catalogue cannot be read, positions are still listed with net = null. */
export async function listCfdPositionsWithNet(env, { fetchImpl = fetch } = {}) {
  const listed = await listCfdPositions(env, { fetchImpl });
  if (!listed.ok) return listed;
  const catalogue = await bitgetCfdRequest(env, '/api/v3/cfd/account/instruments', { fetchImpl });
  const rows = catalogue.ok && Array.isArray(catalogue.payload?.data) ? catalogue.payload.data.map(normaliseCfdInstrument) : [];
  const bySymbol = new Map(rows.map((i) => [i.symbol, i]));
  const positions = listed.positions.map((p) => netProfitView(p, bySymbol.get(p.symbol)));
  return {
    ok: true, unreadable: listed.unreadable, instrumentsAvailable: catalogue.ok,
    positions, summary: summariseCfdPositions(positions),
  };
}
