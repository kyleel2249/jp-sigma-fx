import test from 'node:test';
import assert from 'node:assert/strict';
import { liveReadiness, forexStrategyStateStatus, isLiveUidAuthorized, onRequestGet } from '../functions/api/health.js';
import { D1BudgetError, resetD1Guard } from '../functions/_lib/d1-guard.js';
import { ledgerHealthStatus } from '../functions/_lib/ledger.js';

const validEnv = {
  TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'authorised-account',
  BITGET_API_KEY: 'test-key', BITGET_SECRET_KEY: 'test-secret', BITGET_API_PASSPHRASE: 'test-passphrase',
};

function utaFetch({ reject = false } = {}) {
  return async (url) => {
    if (String(url).includes('/api/v2/public/time')) return new Response(JSON.stringify({
      code: '00000', data: { serverTime: String(Date.now()) },
    }), { status: 200 });
    assert.ok(String(url).includes('/api/v3/account/settings'), 'signed probe must use UTA v3');
    return new Response(JSON.stringify(reject
      ? { code: '40009', msg: 'signature rejected', data: null }
      : { code: '00000', data: { accountMode: 'uta', holdMode: 'one_way_mode' } }), { status: reject ? 400 : 200 });
  };
}

test('live readiness requires authenticated production Bitget UTA v3 access and an allowlist', async () => {
  const ready = await liveReadiness(validEnv, utaFetch());
  assert.equal(ready.liveExecutionReady, true);
  assert.equal(ready.bitgetApiAuthenticated, true);
  assert.equal(ready.liveExchange, 'bitget');
});

test('live readiness fails closed when Bitget UTA authentication or endpoint is invalid', async () => {
  const rejected = await liveReadiness(validEnv, utaFetch({ reject: true }));
  assert.equal(rejected.liveExecutionReady, false);
  assert.equal(rejected.bitgetApiAuthenticated, false);
  const wrongEndpoint = await liveReadiness({ ...validEnv, BITGET_BASE_URL: 'https://api-testnet.bitget.com' }, async () => {
    throw new Error('must not call untrusted endpoint');
  });
  assert.equal(wrongEndpoint.liveExecutionReady, false);
});

test('live readiness needs a non-empty allowlist (explicit UIDs or *) and the live flags', async () => {
  const noAllowlist = await liveReadiness({ ...validEnv, LIVE_TRADING_UIDS: '' }, utaFetch());
  assert.equal(noAllowlist.liveExecutionReady, false);
  const wildcard = await liveReadiness({ ...validEnv, LIVE_TRADING_UIDS: '*' }, utaFetch());
  assert.equal(wildcard.liveExecutionReady, true);
  assert.equal(wildcard.allowlistConfigured, true);
  assert.equal(wildcard.wildcardAllowlist, true);
  assert.equal(wildcard.allowlistPolicy, 'any_signed_in_user');
  const paper = await liveReadiness({ ...validEnv, TRADING_MODE: 'paper' }, async () => {
    throw new Error('paper mode must not make exchange calls');
  });
  assert.equal(paper.liveExecutionReady, false);
});

test('live readiness accepts explicit UID lists and wildcard mixed with UIDs', async () => {
  const explicit = await liveReadiness({ ...validEnv, LIVE_TRADING_UIDS: 'uid-one, uid-two' }, utaFetch());
  assert.equal(explicit.liveExecutionReady, true);
  assert.equal(explicit.allowlistPolicy, 'explicit_uids');
  const mixed = await liveReadiness({ ...validEnv, LIVE_TRADING_UIDS: 'uid-one,*' }, utaFetch());
  assert.equal(mixed.liveExecutionReady, true);
  assert.equal(mixed.allowlistConfigured, true);
  assert.equal(mixed.allowlistPolicy, 'any_signed_in_user');
});

test('Forex strategy readiness verifies migrated state and signal journal schema', async () => {
  const statements = [];
  const db = { prepare(sql) {
    statements.push(sql);
    return { first: async () => null };
  } };
  assert.deepEqual(await forexStrategyStateStatus({ LEDGER_DB: db }), { status: 'ready', reason: null });
  assert.match(statements[0], /strategy_state/);
  assert.match(statements[1], /execution_status/);
  const missingColumn = await forexStrategyStateStatus({ LEDGER_DB: { prepare: () => ({ first: async () => { throw new Error('no such column: execution_status'); } }) } });
  assert.deepEqual(missingColumn, { status: 'migration_missing', reason: 'schema_column_missing' });
  const quota = await forexStrategyStateStatus({ LEDGER_DB: { prepare: () => ({ first: async () => { throw new Error('D1 daily row read limit exceeded 7500'); } }) } });
  assert.deepEqual(quota, { status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted' });
  assert.deepEqual(await forexStrategyStateStatus({}), { status: 'not_bound', reason: 'd1_binding_missing' });
});

test('ledger and Forex health classify the guard exhaustion error as D1 quota exhaustion', async () => {
  const exhausted = () => new D1BudgetError('user_trading_pairs', Date.UTC(2026, 11, 16), 'exhausted');
  const db = { prepare: () => ({ first: async () => { throw exhausted(); } }) };
  assert.deepEqual(await ledgerHealthStatus({ LEDGER_DB: db }), {
    status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted', errorCode: 'd1_read_budget',
  });
  assert.deepEqual(await forexStrategyStateStatus({ LEDGER_DB: db }), {
    status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted',
  });
});

test('device Live authorization: exact UID, or any signed-in user when * is listed', () => {
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: 'uid-one,uid-two' }, 'uid-one'), true);
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: 'uid-one,uid-two' }, 'uid-three'), false);
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: '*' }, 'uid-one'), true);
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: 'uid-one,*' }, 'uid-two'), true);
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: '*' }, null), false);
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: '' }, 'uid-one'), false);
  assert.equal(isLiveUidAuthorized({ LIVE_TRADING_UIDS: 'uid-one' }, null), false);
});

test('public health exposes aggregate D1 quota diagnostics without per-table data', async () => {
  resetD1Guard();
  const response = await onRequestGet({
    request: new Request('https://x.test/api/health'),
    env: {
      TRADING_MODE: 'paper',
      LIVE_TRADING_ENABLED: 'false',
      LEDGER_DB: { prepare: () => ({ first: async () => null }) },
    },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.d1.dailyBudget, 2_000_000);
  assert.equal(body.d1.freeTierReadLimit, 5_000_000);
  assert.equal(typeof body.d1.estimatedReadsToday, 'number');
  assert.equal(typeof body.d1.shedStartsAt, 'number');
  assert.equal('tables' in body.d1, false);
});
