import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_RETEST_AGENTS } from '../functions/_lib/fx-break-retest.js';
import { agentSelectionKey, isAgentSelected, selectedAgents, unselectedAgents } from '../functions/_lib/selected-scope.js';

test('an empty selection analyses no agent', () => {
  assert.deepEqual(selectedAgents(ALL_RETEST_AGENTS, []), []);
  assert.deepEqual(selectedAgents(ALL_RETEST_AGENTS, undefined), []);
});

test('only the agent for a selected pair is analysed', () => {
  const picked = selectedAgents(ALL_RETEST_AGENTS, ['GBPUSDUSDT']).map((a) => a.id);
  assert.deepEqual(picked, ['fx-gbpusd']);
});

test('a cross runs only when its own pair is selected, not because its leg is', () => {
  const eurgbp = ALL_RETEST_AGENTS.find((a) => a.id === 'fx-eurgbp');
  assert.equal(isAgentSelected(eurgbp, ['EURUSDUSDT', 'GBPUSDUSDT']), false);
  assert.equal(isAgentSelected(eurgbp, ['EURGBPUSDT']), true);
  assert.equal(agentSelectionKey(eurgbp), 'EURGBPUSDT');
});

test('unselected agents are reported separately', () => {
  const left = unselectedAgents(ALL_RETEST_AGENTS, ['USDJPYUSDT']).map((a) => a.id);
  assert.ok(!left.includes('fx-usdjpy'));
  assert.equal(left.length, ALL_RETEST_AGENTS.length - 1);
});
