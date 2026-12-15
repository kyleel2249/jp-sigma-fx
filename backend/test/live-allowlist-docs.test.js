import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveExecution } from '../functions/api/orders.js';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('env example never advertises wildcard Live access and the server refuses it', () => {
  const example = read('../../.env.example');
  assert.doesNotMatch(example, /\*\s*=\s*any signed-in user/i);
  assert.match(example, /LIVE_TRADING_UIDS=.*empty or \* authorizes nobody/);
  const env = { TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: '*' };
  assert.equal(resolveExecution(env, 'live', 'any-uid').denied, 'live_not_authorized_for_user');
  assert.equal(resolveExecution({ ...env, LIVE_TRADING_UIDS: 'uid-1' }, 'live', 'uid-1').denied, undefined);
});

test('retest docs do not claim named pairs are auto-added to the Day selection', () => {
  for (const file of ['../../README.md', '../../docs/FX_BREAK_RETEST.md']) {
    assert.doesNotMatch(read(file), /added to the Day selection automatically|adds the five named pairs/i, file);
  }
});
