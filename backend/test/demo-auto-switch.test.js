import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../app/src/main/java/com/scalper/bot/${path}`, import.meta.url), 'utf8');

test('the Demo-only entry path never reaches a Live order call', () => {
  const controller = read('trading/AutoTradeController.kt');
  const body = controller.slice(controller.indexOf('private suspend fun enterDemo('), controller.indexOf('// ---- Helpers'));
  assert.match(body, /ExecutionRouter\.submitDemoOnly\(/);
  assert.doesNotMatch(body, /placeOrder|executeLive|OrderLedger/);
});

test('the Auto switch drives the environment in view', () => {
  const screen = read('ui/screens/TradeScreen.kt');
  assert.match(screen, /if \(demoView\) AutoTradeController\.startDemo\(\)/);
  assert.match(screen, /if \(demoView\) AutoTradeController\.stopDemo\(/);
});
