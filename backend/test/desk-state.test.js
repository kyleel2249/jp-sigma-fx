import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './helpers-d1.js';
import { onRequestGet as read, onRequestPost as write } from '../functions/api/desk-state.js';

const post = (body, env) => write({ request: new Request('https://x/api/desk-state', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env });
const get = (env) => read({ request: new Request('https://x/api/desk-state'), env });

test('desk state round-trips per owner and a newer backup replaces the old one', async () => {
  const env = { LEDGER_DB: makeD1(), DEFAULT_USER_ID: 'owner-1' };
  const empty = await (await get(env)).json();
  assert.deepEqual(empty, { ok: true, text: '', updatedMs: 0 });
  assert.equal((await post({ text: 'v1', updatedMs: 1000 }, env)).status, 200);
  assert.equal((await post({ text: 'v2', updatedMs: 2000 }, env)).status, 200);
  assert.deepEqual(await (await get(env)).json(), { ok: true, text: 'v2', updatedMs: 2000 });
  const other = { LEDGER_DB: env.LEDGER_DB, DEFAULT_USER_ID: 'owner-2' };
  assert.equal((await (await get(other)).json()).text, '');
});

test('desk state rejects malformed, empty and oversized bodies', async () => {
  const env = { LEDGER_DB: makeD1() };
  assert.equal((await post('not json', env)).status, 400);
  assert.equal((await post({ text: '', updatedMs: 1 }, env)).status, 400);
  assert.equal((await post({ text: 'x', updatedMs: 'later' }, env)).status, 400);
  assert.equal((await post({ text: 'x'.repeat(900_001), updatedMs: 1 }, env)).status, 400);
});

test('desk state reports an unavailable database instead of pretending to save', async () => {
  assert.equal((await post({ text: 'x', updatedMs: 1 }, {})).status, 503);
  assert.equal((await get({})).status, 503);
});
