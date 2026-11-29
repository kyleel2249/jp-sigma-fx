export interface Candle {
  timestampMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface BacktestConfig {
  initialEquity: number;
  riskPerTradePct: number;
  stopLossPct: number;
  takeProfitPct: number;
  feeRate: number;
  slippageRate: number;
}

export interface BacktestResult {
  finalEquity: number;
  netPnl: number;
  tradeCount: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  equityCurve: Array<{ timestampMs: number; equity: number }>;
}

export function sma(values: number[], period: number): Array<number | null> {
  if (!Number.isInteger(period) || period <= 0) {
    throw new Error('SMA period must be a positive integer.');
  }
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;

  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      out[i] = null;
      continue;
    }
    sum += v;
    if (i >= period) {
      const prev = values[i - period];
      if (Number.isFinite(prev)) sum -= prev;
    }
    if (i >= period - 1) {
      out[i] = sum / period;
    }
  }
  return out;
}

export function ema(values: number[], period: number): Array<number | null> {
  if (!Number.isInteger(period) || period <= 0) {
    throw new Error('EMA period must be a positive integer.');
  }
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;

  const multiplier = 2 / (period + 1);
  let seedSum = 0;
  for (let i = 0; i < period; i++) {
    if (!Number.isFinite(values[i])) return out;
    seedSum += values[i];
  }
  let prevEma = seedSum / period;
  out[period - 1] = prevEma;

  for (let i = period; i < values.length; i++) {
    const price = values[i];
    if (!Number.isFinite(price)) {
      out[i] = prevEma;
      continue;
    }
    prevEma = (price - prevEma) * multiplier + prevEma;
    out[i] = prevEma;
  }
  return out;
}

export function rsi(closes: number[], period = 14): Array<number | null> {
  if (!Number.isInteger(period) || period <= 0) {
    throw new Error('RSI period must be a positive integer.');
  }
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;

  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function runEmaCrossBacktest(
  candles: Candle[],
  fastPeriod: number,
  slowPeriod: number,
  cfg: BacktestConfig
): BacktestResult {
  const closes = candles.map((c) => c.close);
  const fast = ema(closes, fastPeriod);
  const slow = ema(closes, slowPeriod);

  let cash = cfg.initialEquity;
  let peakEquity = cash;
  let maxDrawdownPct = 0;
  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let tradeCount = 0;

  let openLong: {
    entryPrice: number;
    qty: number;
    stopPrice: number;
    tpPrice: number;
  } | null = null;

  const equityCurve: Array<{ timestampMs: number; equity: number }> = [];

  for (let i = 1; i < candles.length; i++) {
    const candle = candles[i];

    if (openLong) {
      let exitPrice: number | null = null;
      if (candle.low <= openLong.stopPrice) {
        exitPrice = openLong.stopPrice * (1 - cfg.slippageRate);
      } else if (candle.high >= openLong.tpPrice) {
        exitPrice = openLong.tpPrice * (1 - cfg.slippageRate);
      }

      if (exitPrice !== null) {
        const grossProceeds = openLong.qty * exitPrice;
        const exitFee = grossProceeds * cfg.feeRate;
        const netProceeds = grossProceeds - exitFee;
        const tradePnl = netProceeds - openLong.qty * openLong.entryPrice;

        cash += netProceeds;
        tradeCount += 1;
        if (tradePnl >= 0) {
          wins += 1;
          grossProfit += tradePnl;
        } else {
          grossLoss += Math.abs(tradePnl);
        }
        openLong = null;
      }
    }

    const prevFast = fast[i - 1];
    const prevSlow = slow[i - 1];
    const priorPrevFast = i >= 2 ? fast[i - 2] : null;
    const priorPrevSlow = i >= 2 ? slow[i - 2] : null;

    if (
      !openLong &&
      prevFast !== null &&
      prevSlow !== null &&
      priorPrevFast !== null &&
      priorPrevSlow !== null &&
      priorPrevFast <= priorPrevSlow &&
      prevFast > prevSlow &&
      candle.open > 0
    ) {
      const entryPrice = candle.open * (1 + cfg.slippageRate);
      const stopPrice = entryPrice * (1 - cfg.stopLossPct);
      const tpPrice = entryPrice * (1 + cfg.takeProfitPct);
      const riskBudget = cash * (cfg.riskPerTradePct / 100);
      const perUnitRisk = Math.max(entryPrice - stopPrice, 1e-8);
      const qty = riskBudget / perUnitRisk;
      const notional = qty * entryPrice;
      const entryFee = notional * cfg.feeRate;

      if (notional + entryFee <= cash && qty > 0) {
        cash -= notional + entryFee;
        openLong = { entryPrice, qty, stopPrice, tpPrice };
      }
    }

    const markToMarketEquity = openLong ? cash + openLong.qty * candle.close : cash;
    if (markToMarketEquity > peakEquity) peakEquity = markToMarketEquity;
    const ddPct = peakEquity > 0 ? ((peakEquity - markToMarketEquity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    equityCurve.push({
      timestampMs: candle.timestampMs,
      equity: Number(markToMarketEquity.toFixed(4)),
    });
  }

  const finalEquity = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : cfg.initialEquity;
  const netPnl = Number((finalEquity - cfg.initialEquity).toFixed(4));
  const winRatePct = tradeCount > 0 ? Number(((wins / tradeCount) * 100).toFixed(2)) : 0;
  const profitFactor =
    grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? Infinity : 0;

  return {
    finalEquity,
    netPnl,
    tradeCount,
    winRatePct,
    profitFactor,
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    equityCurve,
  };
}
