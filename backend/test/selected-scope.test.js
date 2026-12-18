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

test('the only agent is GBPUSD and runs only when its own pair is selected', () => {
  assert.deepEqual(ALL_RETEST_AGENTS.map((a) => a.id), ['fx-gbpusd']);
  const gbp = ALL_RETEST_AGENTS[0];
  assert.equal(isAgentSelected(gbp, ['EURUSDUSDT']), false);
  assert.equal(isAgentSelected(gbp, ['GBPUSDUSDT']), true);
  assert.equal(agentSelectionKey(gbp), 'GBPUSDUSDT');
});

test('unselected agents are reported separately', () => {
  assert.deepEqual(unselectedAgents(ALL_RETEST_AGENTS, ['USDJPYUSDT']).map((a) => a.id), ['fx-gbpusd']);
  assert.deepEqual(unselectedAgents(ALL_RETEST_AGENTS, ['GBPUSDUSDT']), []);
});
