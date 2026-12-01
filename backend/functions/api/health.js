import { json } from '../_lib/http.js';

export async function onRequestGet({ env }) {
  return json({
    ok: true,
    service: 'jp-bots-api',
    tradingMode: env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true' ? 'live' : 'paper',
    authConfigured: Boolean(env.FIREBASE_PROJECT_ID),
  });
}
