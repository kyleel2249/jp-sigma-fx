import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGENT_STRATEGIES, validateForexContractSession } from '../functions/_lib/forex-policy.js';

const AGENTS = [
  ['gbp_day', 'GBP Day Trader', 'GBPUSDUSDT', 'FOREX:MTF_BREAK_RETEST'],
  ['scalp_momentum', 'Momentum Scalper', 'GBPUSDUSDT', 'FOREX:SCALP_EMA_MOMENTUM'],
  ['gold_day', 'Gold Day Trader', 'XAUUSDT', 'GOLD:MTF_BREAK_RETEST'],
  ['gold_scalper', 'Gold Scalper', 'XAUUSDT', 'GOLD:SCALP_EMA_MOMENTUM'],
];

test('every agent may open LONG and SHORT with its own strategy', () => {
  for (const [botId, name, symbol, strategyId] of AGENTS) {
    for (const side of ['LONG', 'SHORT']) {
      assert.equal(validateForexContractSession({ botId, symbol, strategyId, side }).ok, true, `${botId} ${side}`);
      assert.equal(validateForexContractSession({ botId: name, agentId: name, symbol, strategyId, side }).ok, true, name);
    }
  }
});

test('no agent may submit another agent\'s strategy', () => {
  for (const [botId] of AGENTS) {
    for (const [other, , symbol, strategyId] of AGENTS) {
      if (other === botId) continue;
      const result = validateForexContractSession({ botId, symbol, strategyId, side: 'LONG' });
      assert.deepEqual(result.errors, ['agent_strategy_assignment_mismatch'], `${botId} as ${other}`);
    }
  }
});

test('the server table matches the app assignments', () => {
  const app = readFileSync(new URL('../../app/src/main/java/com/scalper/bot/trading/StrategyAssignments.kt', import.meta.url), 'utf8');
  assert.equal(app.match(/Assignment\([^)]*STRATEGY_ID\)/g).length, AGENTS.length);
  for (const [botId, , , strategyId] of AGENTS) assert.equal(AGENT_STRATEGIES[botId], strategyId);
});
