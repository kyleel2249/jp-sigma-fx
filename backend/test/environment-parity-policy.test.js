import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the permanent Live/Demo parity rule remains prominent and repository-wide', () => {
  const readme = read('../../README.md');
  const policy = read('../../docs/EXECUTION_ENVIRONMENT_PARITY.md');
  assert.match(readme, /Permanent Live \+ Demo Environment Parity Policy/);
  assert.match(policy, /Every future change must apply equally to Live and Demo/);
  assert.match(policy, /assessment selector is presentation state only/i);
  assert.match(policy, /Demo must have no code path, credentials, permissions or network route/i);
});

test('the Android router fans out to Demo asynchronously without changing the Live execution owner', () => {
  const router = read('../../app/src/main/java/com/scalper/bot/trading/ExecutionRouter.kt');
  const mode = read('../../app/src/main/java/com/scalper/bot/data/TradingModeStore.kt');
  assert.match(router, /scope\.launch \{ submitDemoShadow\(/);
  assert.match(router, /scope\.launch \{ closeDemoShadow\(/);
  assert.match(mode, /fun current\(\): String = LIVE/);
  assert.match(mode, /assessmentModeState/);
});

test('Demo execution remains a separate credential-free adapter and deployment verifies its D1 schema', () => {
  const orders = read('../functions/api/orders.js');
  const simulator = read('../functions/_lib/demo-execution.js');
  const workflow = read('../../.github/workflows/ci.yml');
  assert.match(orders, /requestedMode === 'demo'/);
  assert.match(orders, /placeDemoOrder\(/);
  assert.doesNotMatch(simulator, /BITGET_API_KEY|BITGET_SECRET_KEY|BITGET_API_PASSPHRASE/);
  for (const table of ['demo_wallets', 'demo_orders', 'demo_positions', 'demo_fills', 'demo_wallet_events', 'demo_history_marks']) {
    assert.ok(workflow.includes(table), `deployment migration verification must include ${table}`);
  }
});