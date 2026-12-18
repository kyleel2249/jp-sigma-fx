#!/usr/bin/env node
// The previous weekend runner evaluated a different 15m/1h retest model and several non-approved variants.
// It must not label those results as GBPUSD MTF evidence or publish them as live eligibility.
// The canonical H4/H1/M5 GBPUSDUSDT validation is implemented by ForexBacktester and ForexValidationRunner in Android.
// This compatibility job now publishes an advisory empty ranking only; an unproven strategy is not benched.

import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const OUT = env.RESEARCH_OUT || 'weekend-research';
const STRATEGY_ID = 'FOREX:MTF_BREAK_RETEST';
const SYMBOL = 'GBPUSDUSDT';

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const generatedAt = new Date().toISOString();
  const payload = {
    generatedAt,
    symbols: [SYMBOL],
    eligible: [],
    benched: [],
    candidates: [],
    research: [{
      symbol: SYMBOL,
      strategyId: STRATEGY_ID,
      performanceStatus: 'UNPROVEN',
      evidenceClassification: 'insufficient_evidence',
      eligibleForControlledLiveEvidence: true,
      eligibleForLivePromotion: false,
      note: 'The legacy 15m/1h research model is retired. Use the app H4/H1/M5 GBPUSD Multi-Timeframe Strategy backtest and actual Bitget Live outcomes for performance evidence.'
    }],
    marketConditions: ['TRENDING', 'RANGING', 'VOLATILE'],
    statusDefinitions: {
      UNPROVEN: 'Not enough reliable strategy performance evidence yet; collect controlled Live observations.',
      PROMISING: 'Early positive evidence, not yet fully validated.',
      VALIDATED: 'The independent validation and forward-evidence criteria have passed.',
      FAILED: 'Sufficient measured evidence demonstrates genuine strategy failure.'
    }
  };
  fs.writeFileSync(path.join(OUT, 'rankings.json'), JSON.stringify(payload, null, 2));
  const report = [
    '# GBPUSDUSDT dedicated strategy research',
    '',
    `Generated: ${generatedAt}`,
    '',
    `- Instrument: ${SYMBOL} Bitget USDT perpetual only.`,
    `- Strategy: ${STRATEGY_ID} (H4 trend/zones → H1 close breakout → M5 retest/rejection).`,
    '- Strategy performance status: UNPROVEN until the dedicated MTF engine has enough measured evidence.',
    '- UNPROVEN is not a rejection and is not sent to the backend as a benched strategy.',
    '- Market conditions (TRENDING, RANGING, VOLATILE) are separate observations, not strategy performance labels.',
    '- The retired 15m/1h generic FX retest evaluator is not used to score, validate or rank the dedicated strategy.',
    '- Actual Live order permission remains subject to quote freshness, setup confirmation, session policy, account authorization, Bitget contract rules, margin, quantity, spread/slippage, reconciliation and all existing execution controls.',
    '',
    '## Status meanings',
    '',
    '| Status | Meaning |',
    '|---|---|',
    '| UNPROVEN | Evidence is insufficient; continue controlled Live evidence collection. |',
    '| PROMISING | Early positive performance evidence; not yet fully validated. |',
    '| VALIDATED | Validation and required forward evidence have passed. |',
    '| FAILED | Sufficient measured evidence demonstrates genuine strategy failure. |',
    '',
    'No ranking or strategy rejection is published by this compatibility job. The empty ranking is advisory only and cannot veto a valid MTF signal.',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'report.md'), report);
  console.log(report);

  if (String(env.PUBLISH_RANKINGS).toLowerCase() === 'true') {
    if (!env.BACKEND_BASE_URL || !env.DEPT_RUNNER_TOKEN) {
      throw new Error('PUBLISH_RANKINGS needs BACKEND_BASE_URL and DEPT_RUNNER_TOKEN');
    }
    const response = await fetch(`${env.BACKEND_BASE_URL.replace(/\\/+$/, '')}/api/strategy/rankings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gold-scheduler-token': env.DEPT_RUNNER_TOKEN },
      body: JSON.stringify({ periodDays: 0, eligible: [], benched: [] }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) {
      throw new Error(`Publishing the advisory empty ranking failed (HTTP ${response.status}): ${body?.error || 'no response'}`);
    }
    console.log('Advisory empty ranking published; no strategy was benched.');
  }
}

main().catch((error) => { console.error('GBPUSD MTF research status failed:', error?.message || error); process.exit(1); });
