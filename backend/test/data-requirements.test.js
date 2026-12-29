import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const appFile = (rel) => readFileSync(fileURLToPath(new URL(`../../app/src/main/java/com/scalper/bot/${rel}`, import.meta.url)), 'utf8');

test('live scan, backtest and forward test use the same GBPUSD MTF H1/M5 strategy', () => {
  const controller = appFile('trading/AutoTradeController.kt');
  assert.match(controller, /forexKlines\(symbol, "1h", 420\)/);
  assert.match(controller, /forexKlines\(symbol, "5m", 300\)/);
  assert.match(controller, /ForexMultiTimeframeBreakRetest\.evaluateFromH1/);
  assert.match(controller, /ForexMultiTimeframeBreakRetest\.STRATEGY_ID/);

  const backtester = appFile('trading/ForexBacktester.kt');
  assert.match(backtester, /ForexMultiTimeframeBreakRetest\.evaluateFromH1/);
  // Backtests admit entries in every session, like the live entry policy.
  assert.match(backtester, /TradingSession\.values\(\)\.any \{ SessionSchedule\.isOpen/);

  const lab = appFile('lab/StrategyLab.kt');
  // H1 covers the whole M5 period plus warm-up, not just the newest 420 candles.
  assert.match(lab, /BacktestData\.forex\(symbol, "1h", chosen\.bars \/ 12 \+ ForexBacktester\.H1_WINDOW\)/);
  assert.match(lab, /BacktestData\.forex\(symbol, "5m"/);
  assert.match(lab, /ForexBacktester\.run\(symbol, h1, m5, sessionsOnly = true[,)]/);
  assert.match(lab, /ForexMultiTimeframeBreakRetest\.STRATEGY_ID/);

  // The Backtest and Forward test buttons replay through the same backtester and session rule.
  assert.match(appFile('lab/TestRuns.kt'), /ForexBacktester\.run\(\s*SYMBOL, h1, m5, sessionsOnly = true/);
});

test('the order endpoint does not run a second strategy or session approval engine', () => {
  const orders = readFileSync(fileURLToPath(new URL('../functions/api/orders.js', import.meta.url)), 'utf8');
  assert.match(orders, /validateForexContractSession\(body/);
  for (const legacyGate of ['evaluateSessionSetup(', 'reviewOrderIntent(', 'marketIntelligence(', 'validateAutomatedForexOrder(']) {
    assert.equal(orders.includes(legacyGate), false, legacyGate);
  }
});
