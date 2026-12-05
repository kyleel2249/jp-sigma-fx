import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { riskPolicyFromEnv } from '../functions/_lib/risk.js';

test('the deployed configuration leaves live Gold entries to the phone', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const owner = toml.match(/^GOLD_EXECUTION_OWNER\s*=\s*"(\w+)"/m)?.[1];
  assert.equal(riskPolicyFromEnv({ GOLD_EXECUTION_OWNER: owner }).goldOwner, 'app');
});
