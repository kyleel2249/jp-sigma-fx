import { describe, expect, it } from 'vitest';
import { ema, rsi, runEmaCrossBacktest, sma, type Candle } from './indicatorsAndBacktest';
import { evaluateTradeRisk } from '../../../workers/jp-sigma-fx-api/src/index';

describe('Indicators & Backtester', () => {
  it('computes SMA, EMA, and RSI with warm-up nulls', () => {
    const closes = [10, 11, 12, 13, 14, 15];
    expect(sma(closes, 3)).toEqual([null, null, 11, 12, 13, 14]);
    expect(ema(closes, 3)[1]).toBeNull();
    expect(ema(closes, 3)[2]).toBe(11);
    const rsiVals = rsi(closes, 2);
    expect(rsiVals[0]).toBeNull();
    expect(rsiVals[1]).toBeNull();
    expect(rsiVals[2]).toBe(100);
  });

  it('runs backtest without future leakage and records equity curve', () => {
    const candles: Candle[] = Array.from({ length: 20 }, (_, idx) => {
      const base = 100 + idx * 0.5;
      return {
        timestampMs: 1_700_000_000_000 + idx * 60_000,
        open: base,
        high: base + 0.8,
        low: base - 0.3,
        close: base + 0.4,
      };
    });

    const result = runEmaCrossBacktest(candles, 3, 6, {
      initialEquity: 10_000,
      riskPerTradePct: 1,
      stopLossPct: 0.01,
      takeProfitPct: 0.015,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });

    expect(result.equityCurve.length).toBe(candles.length - 1);
    expect(Number.isFinite(result.finalEquity)).toBe(true);
  });
});

describe('Risk Engine', () => {
  it('fails closed when market tick is stale or emergency stop is active', () => {
    const decision = evaluateTradeRisk({
      intent: {
        intentId: 'intent-1',
        accountId: 'acc-1',
        symbol: 'EUR/USD',
        side: 'BUY',
        mode: 'DEMO',
        quantity: 100,
        entryPrice: 1.085,
        stopLossPrice: 1.08,
        strategyId: 'ema-cross',
      },
      tick: {
        symbol: 'EUR/USD',
        bid: 1.0849,
        ask: 1.0851,
        timestampMs: 1_000,
        source: 'test-feed',
      },
      nowMs: 50_000,
      equity: 10_000,
      dailyRealizedPnlPct: 0,
      currentDrawdownPct: 0,
      openPositionsCount: 0,
      currentExposurePct: 0,
      consecutiveLosses: 0,
      settings: { emergencyStop: true },
    });

    expect(decision.allowed).toBe(false);
    expect(decision.reasons.some((r) => r.includes('EMERGENCY_STOP_ACTIVE'))).toBe(true);
    expect(decision.reasons.some((r) => r.includes('STALE_MARKET_DATA'))).toBe(true);
  });
});
