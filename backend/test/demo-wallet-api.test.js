import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequestPost } from '../functions/api/demo/wallet.js';
import { onRequestGet } from '../functions/api/demo/state.js';

function ledger() {
  const db = new DatabaseSync(':memory:');
  for (const f of ['0028_demo_execution_ledger.sql', '0029_demo_wallet_events.sql', '0030_demo_history_marks.sql']) db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({ sql, args, bind: (...v) => statement(sql, v),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null });
  return { prepare: (sql) => statement(sql), batch: async (list) => list.map((s) => db.prepare(s.sql).run(...s.args)) };
}
const post = (env, body) => onRequestPost({ env, request: new Request('https://x.test/api/demo/wallet', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) });

test('wallet API edits the Demo balance and the state API reports equity from it', async () => {
  const env = { LEDGER_DB: ledger() };
  const saved = await post(env, { action: 'set_equity', amountUsdt: 750 });
  assert.equal(saved.status, 200);
  const state = await (await onRequestGet({ env, request: new Request('https://x.test/api/demo/state') })).json();
  assert.equal(state.account.equityUsdt, 750);
  assert.equal(state.wallet.balance_usdt, 750);
  assert.equal(state.walletEvents[0].action, 'set_equity');
});

test('wallet API refuses bad input, a disabled Demo and a missing ledger', async () => {
  const env = { LEDGER_DB: ledger() };
  assert.equal((await post(env, 'not json')).status, 400);
  assert.equal((await post(env, [1])).status, 400);
  assert.equal((await post(env, { action: 'set_balance', amountUsdt: -1 })).status, 422);
  assert.equal((await post({ ...env, DEMO_ENABLED: 'false' }, { action: 'reset' })).status, 403);
  assert.equal((await post({}, { action: 'reset' })).status, 503);
});
