import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveExecution } from '../functions/api/orders.js';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('server Live gate: * authorizes any signed-in user, an empty list authorizes nobody', () => {
  const env = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: '*' };
  assert.equal(resolveExecution(env, 'live', 'any-uid').denied, undefined);
  assert.equal(resolveExecution(env, 'live', '').denied, 'live_not_authorized_for_user');
  assert.equal(resolveExecution({ ...env, LIVE_TRADING_UIDS: '' }, 'live', 'any-uid').denied, 'live_not_authorized_for_user');
  assert.equal(resolveExecution({ ...env, LIVE_TRADING_UIDS: 'uid-1' }, 'live', 'uid-2').denied, 'live_not_authorized_for_user');
  assert.equal(resolveExecution({ ...env, LIVE_TRADING_UIDS: 'uid-1' }, 'live', 'uid-1').denied, undefined);
});

test('retest docs do not claim named pairs are auto-added to the Day selection', () => {
  for (const file of ['../../README.md', '../../docs/FOREX_ONLY_UNIVERSE.md']) {
    assert.doesNotMatch(read(file), /added to the Day selection automatically|adds the five named pairs/i, file);
  }
});
