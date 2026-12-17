import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { listOrders, ledgerStatus, ledgerHealthStatus, outcomeFromResponse, recordIntent, recordIntentOnce, recordOutcome } from '../functions/_lib/ledger.js';
import { onRequest as middleware } from '../functions/api/_middleware.js';
import { onRequestGet as health } from '../functions/api/health.js';

/** Minimal D1 look-alike over real SQLite, running the real migration file. */
function fakeD1({ migrate = true } = {}) {
  const db = new DatabaseSync(':memory:');
  if (migrate) db.exec(readFileSync(new URL('../migrations/0001_order_ledger.sql', import.meta.url), 'utf8'));
  if (migrate) db.exec(readFileSync(new URL('../migrations/0010_trading_pairs.sql', import.meta.url), 'utf8'));
  if (migrate) db.exec(readFileSync(new URL('../migrations/0014_order_ledger_details.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { const result = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes || 0) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
  });
  return { prepare: (sql) => stmt(sql), raw: db };
}

const order = { clientOrderId: 'abcd-1234-efgh', exchange: 'bitget', symbol: 'GBPUSDUSDT', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2 };

test('migration creates the ledger and ledgerStatus reports it', async () => {
  assert.equal(await ledgerStatus({}), 'not_bound');
  assert.equal(await ledgerStatus({ LEDGER_DB: fakeD1() }), 'ready');
  assert.equal(await ledgerStatus({ LEDGER_DB: fakeD1({ migrate: false }) }), 'migration_missing');
});

test('intent then outcome is stored; a retry bumps attempts; another user cannot overwrite', async () => {
  const env = { LEDGER_DB: fakeD1() };
  assert.equal(await recordIntent(env, 'u1', order, 'live', 1000), true);
  assert.equal(await recordIntent(env, 'u1', order, 'live', 2000), true);
  assert.equal(await recordIntent(env, 'attacker', order, 'live', 3000), false); // foreign UID conflict is not reported as a successful write
  await recordOutcome(env, 'attacker', order.clientOrderId, { status: 'accepted' }, 4000); // wrong owner: no row matches
  let row = env.LEDGER_DB.raw.prepare('SELECT * FROM order_ledger').get();
  assert.equal(row.uid, 'u1');
  assert.equal(row.attempts, 2);
  assert.equal(row.status, 'pending');
  await recordOutcome(env, 'u1', order.clientOrderId, { status: 'accepted', mode: 'live', httpStatus: 200, exchangeOrderId: 'ex-1' }, 5000);
  row = env.LEDGER_DB.raw.prepare('SELECT * FROM order_ledger').get();
  assert.deepEqual([row.status, row.mode, row.exchange_order_id], ['accepted', 'live', 'ex-1']);
  assert.equal(JSON.parse(row.details_json).symbol, 'GBPUSDUSDT');
  assert.equal(JSON.parse(row.result_json).exchangeOrderId, 'ex-1');
});

test('one-shot CFD intent rejects same-id retries atomically without incrementing attempts', async () => {
  const env = { LEDGER_DB: fakeD1() };
  const cfdOrder = { ...order, exchange: 'bitget-cfd', symbol: 'EURUSD.s' };
  assert.equal(await recordIntentOnce(env, 'u1', cfdOrder, 'live', 1000), true);
  assert.equal(await recordIntentOnce(env, 'u1', cfdOrder, 'live', 2000), false);
  assert.equal(await recordIntentOnce(env, 'u2', cfdOrder, 'live', 3000), false);
  const row = env.LEDGER_DB.raw.prepare('SELECT * FROM order_ledger').get();
  assert.equal(row.uid, 'u1');
  assert.equal(row.attempts, 1);
  assert.equal(row.status, 'pending');
});

test('ledger failures are swallowed so they can never block an order', async () => {
  const broken = { prepare: () => { throw new Error('d1 down'); } };
  assert.equal(await recordIntent({ LEDGER_DB: broken }, 'u1', order, 'live'), false);
  assert.equal(await recordOutcome({ LEDGER_DB: broken }, 'u1', order.clientOrderId, { status: 'accepted' }), false);
  assert.equal(await recordIntent({}, 'u1', order, 'live'), false);
  assert.equal((await listOrders({ LEDGER_DB: broken }, 'u1')).error, 'ledger_unavailable');
  assert.equal((await listOrders({}, 'u1')).error, 'ledger_not_configured');
});

test('outcomeFromResponse maps responses to statuses', () => {
  assert.equal(outcomeFromResponse(200, { ok: true, mode: 'live', exchangeOrderId: 'x' }).status, 'accepted');
  assert.equal(outcomeFromResponse(200, { ok: true, mode: 'paper' }).status, 'simulated');
  assert.equal(outcomeFromResponse(422, { ok: false, error: 'risk' }).status, 'rejected');
  assert.equal(outcomeFromResponse(502, { ok: false, error: 'exchange_unreachable' }).status, 'ambiguous');
  assert.equal(outcomeFromResponse(504, { ok: false, error: 'gateway_timeout' }).status, 'ambiguous');
  assert.equal(outcomeFromResponse(503, { ok: false, error: 'gateway_error' }).status, 'ambiguous');
  assert.equal(outcomeFromResponse(503, { ok: false, error: 'bitget_positions_unavailable' }).status, 'rejected');
  assert.equal(outcomeFromResponse(500, null).error, 'http_500');
});

test('listOrders is per-user, newest first, and paginates', async () => {
  const env = { LEDGER_DB: fakeD1() };
  for (let i = 0; i < 5; i++) await recordIntent(env, 'u1', { ...order, clientOrderId: `order-000${i}-xx` }, 'paper', 1000 + i);
  await recordIntent(env, 'u2', { ...order, clientOrderId: 'other-0000-xx' }, 'paper', 9000);
  const p1 = await listOrders(env, 'u1', { limit: 2 });
  assert.equal(p1.orders.length, 2);
  assert.ok(p1.orders.every((o) => o.uid === 'u1'));
  assert.ok(p1.orders[0].id > p1.orders[1].id);
  const p2 = await listOrders(env, 'u1', { limit: 2, before: p1.nextCursor });
  assert.ok(p2.orders[0].id < p1.orders[1].id);
  const p3 = await listOrders(env, 'u1', { limit: 2, before: p2.nextCursor });
  assert.equal(p3.nextCursor, null);
});

test('middleware adds CORS/security headers, passes unauthenticated orders through untouched and never records them', async () => {
  const env = { LEDGER_DB: fakeD1(), ALLOWED_ORIGINS: 'https://app.example', FIREBASE_PROJECT_ID: 'p' };
  const request = new Request('https://x/api/orders', { method: 'POST', headers: { origin: 'https://app.example' }, body: JSON.stringify({ ...order, symbol: 'GBPUSDUSDT', side: 'LONG' }) });
  const res = await middleware({ request, env, next: async () => new Response('{"ok":false,"error":"missing_bearer_token"}', { status: 401 }) });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://app.example');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(env.LEDGER_DB.raw.prepare('SELECT COUNT(*) c FROM order_ledger').get().c, 0);
});

test('middleware leaves other routes alone and works when the ledger is not bound', async () => {
  const res = await middleware({ request: new Request('https://x/api/health'), env: {}, next: async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }) });
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(await res.text(), '{"ok":true}');
});

test('health reports the ledger state without leaking anything', async () => {
  const j = await (await health({ request: new Request('https://x/api/health'), env: { LEDGER_DB: fakeD1() } })).json();
  assert.equal(j.ledger, 'ready');
  const k = await (await health({ env: {} })).json();
  assert.equal(k.ledger, 'not_bound');
});

test('middleware records intent and outcome for an authenticated order (real RS256 token)', async () => {
  const { resetJwksCache } = await import('../functions/_lib/auth.js');
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1', alg: 'RS256' };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid: 'k1' });
  const claims = b64({ aud: 'proj', iss: 'https://securetoken.google.com/proj', sub: 'user-1', iat: now, exp: now + 600 });
  const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${head}.${claims}`))).toString('base64url');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  resetJwksCache();
  try {
    const env = { LEDGER_DB: fakeD1(), FIREBASE_PROJECT_ID: 'proj' };
    const body = { clientOrderId: 'abcd-1234-efgh', symbol: 'GBPUSDUSDT', exchange: 'bitget', side: 'LONG', capitalUsd: 10, leverage: 10, tpPercent: 0.4, slPercent: 0.2, requestedMode: 'paper' };
    const request = new Request('https://x/api/orders', { method: 'POST', headers: { authorization: `Bearer ${head}.${claims}.${sig}` }, body: JSON.stringify(body) });
    const pending = [];
    const res = await middleware({ request, env, waitUntil: (p) => pending.push(p), next: async () => new Response('{"ok":true,"mode":"paper","exchangeOrderId":null}', { status: 200 }) });
    await Promise.all(pending);
    assert.equal(res.status, 200);
    const pairs = await import('../functions/api/settings/pairs.js');
    const auth = { authorization: `Bearer ${head}.${claims}.${sig}` };
    const saved = await pairs.onRequestPost({ env, request: new Request('https://x/api/settings/pairs', { method: 'POST', headers: auth, body: '{"symbols":["BTCUSDT"]}' }) });
    assert.equal(saved.status, 400, 'non-Forex symbols cannot be saved');
    const post = (symbol) => middleware({ env, waitUntil: () => {}, next: async () => new Response('{"ok":true}', { status: 200 }),
      request: new Request('https://x/api/orders', { method: 'POST', headers: auth, body: JSON.stringify({ ...body, clientOrderId: `pair-${symbol}`, symbol }) }) });
    assert.equal((await post('GBPUSDUSDT')).status, 200);
    assert.equal((await post('BTCUSDT')).status, 422, 'non-Forex pairs are refused');
    const row = env.LEDGER_DB.raw.prepare("SELECT * FROM order_ledger WHERE client_order_id = 'abcd-1234-efgh'").get();
    // The selected Forex-linked contract intent is recorded in the ledger.
    assert.deepEqual([row.uid, row.requested_mode, row.status, row.mode, row.http_status], ['user-1', 'paper', 'simulated', 'paper', 200]);
  } finally {
    globalThis.fetch = realFetch;
    resetJwksCache();
  }
});

test('CFD lot sizing and protective prices survive in the order journal', async () => {
  const env={LEDGER_DB:fakeD1()};
  const cfd={...order,clientOrderId:'cfd-journal-0001',exchange:'bitget-cfd',symbol:'EURUSD.s',qty:0.04,
    positionNotionalUsd:4320,contractSize:100000,stopLossPrice:1.078,takeProfitPrice:1.084,
    strategyId:'FOREX:MTF_BREAK_RETEST',botId:'day_vector',botName:'Vector',session:'LONDON'};
  assert.equal(await recordIntent(env,'u-cfd',cfd,'live',1000),true);
  await recordOutcome(env,'u-cfd',cfd.clientOrderId,{status:'accepted',mode:'live',httpStatus:200,
    exchangeOrderId:'exchange-123',exchangeRequestId:'request-123',exchangeOrderStatus:'filled',filledQty:'0.04'},2000);
  const row=env.LEDGER_DB.raw.prepare('SELECT * FROM order_ledger').get();
  const details=JSON.parse(row.details_json),result=JSON.parse(row.result_json);
  assert.equal(details.qty,0.04);
  assert.equal(details.stopLossPrice,1.078);
  assert.equal(details.strategyId,'FOREX:MTF_BREAK_RETEST');
  assert.equal(result.exchangeRequestId,'request-123');
  assert.equal(result.filledQty,'0.04');
});

test('ledger health diagnostics distinguish missing binding, migration, quota and generic outage', async () => {
  assert.deepEqual(await ledgerHealthStatus({}), { status: 'not_bound', reason: 'd1_binding_missing', errorCode: null });
  const missing = await ledgerHealthStatus({ LEDGER_DB: { prepare: () => ({ first: async () => { throw new Error('no such table: order_ledger'); } }) } });
  assert.equal(missing.status, 'migration_missing');
  assert.equal(missing.reason, 'schema_table_missing');
  const quota = await ledgerHealthStatus({ LEDGER_DB: { prepare: () => ({ first: async () => { throw new Error("D1 daily row read limit exceeded (7500)"); } }) } });
  assert.equal(quota.status, 'quota_exhausted');
  const down = await ledgerHealthStatus({ LEDGER_DB: { prepare: () => ({ first: async () => { throw new Error('network unavailable'); } }) } });
  assert.equal(down.status, 'unreachable');
  assert.equal(down.reason, 'd1_query_failed');
});
