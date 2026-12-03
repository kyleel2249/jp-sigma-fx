import { json } from '../_lib/http.js';
import { ledgerStatus } from '../_lib/ledger.js';

async function goldStateStatus(env) {
  if (!env?.LEDGER_DB || typeof env.LEDGER_DB.prepare !== 'function') return 'not_bound';
  try {
    await env.LEDGER_DB.prepare('SELECT 1 FROM strategy_state LIMIT 1').first();
    await env.LEDGER_DB.prepare('SELECT execution_status FROM strategy_signals LIMIT 1').first();
    return 'ready';
  } catch (error) {
    return /no such table/i.test(String(error?.message || error)) ? 'migration_missing' : 'unreachable';
  }
}

export async function onRequestGet({ env }) {
  return json({
    ok: true,
    service: 'jp-sigma-fx-api',
    tradingMode: env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper',
    authConfigured: Boolean(env.FIREBASE_PROJECT_ID),
    ledger: await ledgerStatus(env),
    goldStrategyState: await goldStateStatus(env),
    goldSchedulerConfigured: Boolean(env.GOLD_SCHEDULER_TOKEN && env.GOLD_SCHEDULER_TOKEN.length >= 32),
  });
}
