// One place that decides which retest agents may be analysed: only those whose own pair is in the selected-pair list.
// A direct agent (EURUSD) maps to its Bitget contract (EURUSDUSDT). A synthetic cross (EURGBP) maps to its own pair
// (EURGBPUSDT): it is analysed only when that pair itself is selected, never because its underlying leg is.
import { canonicalSymbol } from './trading-universe.js';

/** The selection key of an agent: the pair it reports on, written as a USDT perpetual contract. */
export function agentSelectionKey(agent) {
  return canonicalSymbol(`${String(agent?.symbol ?? '').toUpperCase()}USDT`);
}

export function isAgentSelected(agent, selected) {
  const set = new Set((Array.isArray(selected) ? selected : []).map(canonicalSymbol));
  return set.has(agentSelectionKey(agent));
}

/** The agents that may be analysed for this selection. An empty selection returns nothing. */
export function selectedAgents(agents, selected) {
  return (agents || []).filter((agent) => isAgentSelected(agent, selected));
}

/** The agents set aside because their pair is not selected, for reports. */
export function unselectedAgents(agents, selected) {
  return (agents || []).filter((agent) => !isAgentSelected(agent, selected));
}
