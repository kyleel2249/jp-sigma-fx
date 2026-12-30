import './_fixed-clock.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { onRequestPost as orders } from '../functions/api/orders.js';
import { currentTradingSession } from '../functions/_lib/session-intelligence.js';
import { limitsFromEnv, validateOrder } from '../functions/_lib/risk.js';
import { ACCOUNT_COUNTRY, egressLocation, regionStatus } from '../functions/_lib/regions.js';
import { setPlacement } from '../scripts/set-placement.mjs';
import { removeRetiredSettings } from '../scripts/remove-retired-settings.mjs';

// Open access: any bearer value runs as the identity configured in DEFAULT_USER_ID.
const authorization = 'Bearer open-access';

const env = {
  DEFAULT_USER_ID: 'u1', TRADING_MODE: 'live', LIVE_TRADING_ENABLED: 'true', LIVE_TRADING_UIDS: 'u1',
  BITGET_API_KEY: 'k', BITGET_SECRET_KEY: 's', BITGET_API_PASSPHRASE: 'p', STRATEGY_GOVERNANCE_MODE: 'self_approve',
};
const order = {
  clientOrderId: 'abcd-1234-efgh', exchange: 'bitget', symbol: 'GBPUSDUSDT', side: 'LONG',
  capitalUsd: 10, leverage: 5, tpPercent: 0.8, slPercent: 0.4, requestedMode: 'live',
  strategyId: 'FOREX:MTF_BREAK_RETEST', session: currentTradingSession(new Date()),
  sessionEvidence: {
    observedAtMs: Date.now(), setupType: 'forex_mtf_break_retest',
    marketCondition: 'TRENDING', sessionGateAllowed: true,
    marketDataFresh: true, spreadBps: 2, expectedSlippageBps: 1, orderBookImbalancePct: 10,
    h4Bias: 'LONG', h1Bias: 'LONG', h1CloseBreakout: true,
    m5Retest: true, m5Rejection: true, m5RejectionDirection: 'LONG',
    intelligenceDirection: 'LONG'
  }
};

/** Bitget answers every request with `bitget`; every outgoing request is recorded. */
async function send(body, bitget = () => [{ cloudflare: 'block' }, 403], extraEnv = {}) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || 'GET' });
    const [payload, status] = bitget(String(url));
    return new Response(JSON.stringify(payload), { status });
  };
  try {
    const response = await orders({ request: new Request('https://x/api/orders', { method: 'POST', body: JSON.stringify(body), headers: { authorization } }), env: { ...env, ...extraEnv } });
    return { status: response.status, body: await response.json(), calls: calls.filter((c) => c.url.includes('bitget.com')) };
  } finally { globalThis.fetch = real; }
}

test('only approved FX and Gold defaults pass server risk validation, and only on Bitget', () => {
  const limits = limitsFromEnv({});
  assert.equal(validateOrder(order, limits).ok, true, 'GBPUSDUSDT');
  assert.equal(validateOrder({ ...order, symbol: 'XAUUSDT' }, limits).ok, true, 'XAUUSDT');
  for (const symbol of ['XRPUSDT', 'BTCUSDT', 'ETHUSDT', 'XAUTUSDT', 'SOLUSDT']) assert.equal(validateOrder({ ...order, symbol }, limits).ok, false, symbol);
  for (const exchange of ['bybit', 'mt5']) assert.equal(validateOrder({ ...order, exchange }, limits).ok, false, exchange);
});

test('the order endpoint refuses other symbols and exchanges in Live without calling Bitget', async () => {
  const symbol = await send({ ...order, symbol: 'XRPUSDT', requestedMode: 'live' });
  assert.equal(symbol.body.error, 'approved_instrument_strategy_required');
  assert.equal(symbol.calls.length, 0);
  const exchange = await send({ ...order, exchange: 'bybit', requestedMode: 'live' });
  assert.equal(exchange.body.error, 'unsupported_exchange');
  assert.equal(exchange.calls.length, 0);
});

test('manual new entries require an approved instrument strategy', async () => {
  const manual = { ...order, symbol: 'EURUSDUSDT', strategyId: undefined, agentId: undefined, botId: undefined, agent: undefined };
  const result = await send(manual);
  assert.equal(result.status, 422);
  assert.equal(result.body.error, 'approved_instrument_strategy_required');
  assert.equal(result.calls.length, 0);
});

test('the order endpoint refuses missing execution mode instead of simulating an order', async () => {
  const result = await send({ ...order, requestedMode: undefined });
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'execution_mode_required');
  assert.equal(result.calls.length, 0);
});

test('a blocked backend reports the block and posts nothing to Bitget', async () => {
  const r = await send(order);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'bitget_egress_blocked');
  assert.ok(r.calls.every((c) => c.method === 'GET'), 'no order or leverage request was posted');
});

test('the account country is allowed and every candidate server region is outside the prohibited list', async () => {
  assert.equal(regionStatus(ACCOUNT_COUNTRY), 'not_prohibited');
  for (const country of ['US', 'SG', 'JP', 'HK', 'DE', 'FR']) assert.equal(regionStatus(country), 'prohibited', country);
  const countryOf = { 'aws:af-south-1': 'ZA', 'aws:eu-west-2': 'GB', 'aws:sa-east-1': 'BR' };
  const ci = fs.readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const regions = ci.match(/BITGET_EGRESS_REGIONS \|\| '([^']+)'/)[1].split(' ');
  assert.deepEqual([...regions].sort(), Object.keys(countryOf).sort());
  assert.equal(regions[0], 'aws:sa-east-1', 'the region Bitget accepted is tried first');
  for (const region of regions) assert.equal(regionStatus(countryOf[region]), 'not_prohibited', region);
  const where = await egressLocation(new Request('https://x', { headers: { 'cf-placement': 'remote-CPT' } }),
    async () => new Response('fl=1\ncolo=GRU\nloc=US\n'));
  assert.deepEqual(where, { colo: 'GRU', traceCountry: 'US', placement: 'remote-CPT' }, 'the trace country is reported but never judged');
});

test('placement rewrite pins a region or restores smart placement and rejects junk', () => {
  const toml = fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(setPlacement(toml, 'aws:eu-west-2'), /\[placement\]\nregion = "aws:eu-west-2"\n/);
  assert.match(setPlacement(toml, 'smart'), /\[placement\]\nmode = "smart"\n/);
  assert.throws(() => setPlacement(toml, 'x"\ny = 1'));
});

test('retired Bybit, MT5 and correlation settings are deleted from both Pages environments and verified', async () => {
  const project = { deployment_configs: {
    production: { env_vars: { BYBIT_API_KEY: {}, MT5_API_TOKEN: {}, BITGET_API_KEY: {} } },
    preview: { env_vars: { CORRELATED_SYMBOLS: {} } },
  } };
  const fake = async (_url, init) => {
    if (init?.method === 'PATCH') {
      for (const [name, config] of Object.entries(JSON.parse(init.body).deployment_configs)) {
        for (const key of Object.keys(config.env_vars)) delete project.deployment_configs[name].env_vars[key];
      }
    }
    return new Response(JSON.stringify({ success: true, result: project }));
  };
  const result = await removeRetiredSettings({ CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' }, fake);
  assert.equal(result.removed.length, 3);
  assert.deepEqual(Object.keys(project.deployment_configs.production.env_vars), ['BITGET_API_KEY']);
});

test('retired Gold settings are on the removal list', async () => {
  const { RETIRED } = await import('../scripts/remove-retired-settings.mjs');
  for (const name of ['GOLD_AUTOTRADE_UID', 'GOLD_AUTO_CAPITAL_USD', 'GOLD_AUTO_EXECUTE', 'GOLD_AUTO_LEVERAGE',
    'GOLD_AUTO_MAX_RISK_USD', 'GOLD_EXECUTION_OWNER', 'GOLD_MAX_ENTRY_DRIFT_ATR', 'GOLD_SCHEDULER_TOKEN']) {
    assert.ok(RETIRED.includes(name), name);
  }
});
