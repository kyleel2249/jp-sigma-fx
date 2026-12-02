import { json } from '../_lib/http.js';
import { ledgerStatus } from '../_lib/ledger.js';

export async function onRequestGet({ request, env }) {
  return json({
    ok: true,
    service: 'jp-sigma-fx-api',
    tradingMode: env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper',
    authConfigured: Boolean(env.FIREBASE_PROJECT_ID),
    // 'not_bound' | 'ready' | 'migration_missing' | 'unreachable'. Informational: the ledger never affects trading.
    ledger: await ledgerStatus(env),
  });
}
