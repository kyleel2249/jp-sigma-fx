import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyStrategyEvidence } from '../functions/_lib/strategy-evidence.js';

test('thin samples are insufficient evidence, not genuine strategy failure', () => {
  const result = classifyStrategyEvidence({
    reasons: ['only_4_trades_need_30', 'only_1_out_of_sample_trades_need_8'],
    base: { all: { trades: 4 }, oos: { trades: 1 } },
  });
  assert.equal(result.classification, 'insufficient_evidence');
  assert.equal(result.eligibleForControlledForwardTest, true);
  assert.equal(result.eligibleForLivePromotion, false);
  assert.match(result.explanation, /controlled Demo forward testing/);
  assert.ok(result.reasons.every((r) => r.category === 'sample'));
});

test('negative measured expectancy is a genuine failure', () => {
  const result = classifyStrategyEvidence({
    reasons: ['out_of_sample_expectancy_too_low'],
    base: { all: { trades: 50 }, oos: { trades: 20, expectancyR: -0.12 } },
  });
  assert.equal(result.classification, 'genuine_failure');
  assert.equal(result.eligibleForControlledForwardTest, false);
  assert.equal(result.reasons[0].measured, -0.12);
});

test('bad market data is technical and inconclusive even when other checks are thin', () => {
  const result = classifyStrategyEvidence({
    reasons: ['only_2_trades_need_30'],
    base: { all: { trades: 2 }, oos: { trades: 0 } },
    quality: { missingShare: 0.08, duplicates: 2 },
  });
  assert.equal(result.classification, 'technical_inconclusive');
  assert.match(result.explanation, /Repair the input/);
});

test('passing configured gates means promising, never automatic Live promotion', () => {
  const result = classifyStrategyEvidence({ reasons: [], base: { all: { trades: 40 }, oos: { trades: 15 } } });
  assert.equal(result.classification, 'promising');
  assert.equal(result.eligibleForLivePromotion, false);
});

test('a negative preliminary result with too few trades remains insufficient evidence', () => {
  const result = classifyStrategyEvidence({
    reasons: ['only_3_trades_need_30', 'not_profitable_after_costs'],
    base: { all: { trades: 3, expectancyR: -0.4 }, oos: { trades: 1, expectancyR: -0.4 } },
  });
  assert.equal(result.classification, 'insufficient_evidence');
  assert.equal(result.reasons.find((r) => r.code === 'not_profitable_after_costs').category, 'provisional_performance');
});

import { summarizeIdeaAudit } from '../functions/api/strategy/ideas.js';

test('audit summary groups blockers and flags only repeated co-failures for human review', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({
    classification: 'discarded', mode: i % 2 ? 'live' : 'demo',
    filters: ['signal_freshness', 'signal_score'],
  }));
  const summary = summarizeIdeaAudit(items);
  assert.equal(summary.sampleSize, 6);
  assert.equal(summary.classifications.discarded, 6);
  assert.ok(summary.evidenceFamilies.some((x) => x.family === 'market_data_and_universe'));
  assert.equal(summary.redundancyReviewCandidates.length, 1);
  assert.match(summary.policy, /no filter is auto-relaxed/);
});
