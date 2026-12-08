import { stopLossEnabled } from '../_lib/stop-policy.js';
import { clientKey, json, rateLimit } from '../_lib/http.js';
import { ledgerStatus } from '../_lib/ledger.js';
import { bitgetHeaders } from '../_lib/sign.js';
import { probeBitget } from '../_lib/bitget-net.js';
import { bitgetFetch, isEgressBlock } from '../_lib/bitget.js';
import { riskPolicyFromEnv } from '../_lib/risk.js';
import { ACCOUNT_COUNTRY, egressLocation } from '../_lib/regions.js';
import { TRADING_SYMBOLS } from '../_lib/trading-universe.js';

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

export async function liveReadiness(env, fetchImpl = fetch) {
  const liveMode = env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true';
  const allowlist = String(env.LIVE_TRADING_UIDS || '').split(',').map((uid) => uid.trim()).filter(Boolean);
  const allowlistConfigured = allowlist.length > 0; // an explicit '*' (open to every signed-in account) counts as configured
  const bitgetCredentialsConfigured = Boolean(env.BITGET_API_KEY && env.BITGET_SECRET_KEY && env.BITGET_API_PASSPHRASE);
  const configuredBitgetBase = env.BITGET_BASE_URL || 'https://api.bitget.com';
  const bitgetProductionEndpoint = ['https://api.bitget.com', 'https://capi.bitget.com'].includes(configuredBitgetBase);
  const exchangeCredentialsConfigured = bitgetCredentialsConfigured && bitgetProductionEndpoint;
  let bitgetApiAuthenticated = false;
  let bitgetApiErrorCode = 'not_checked';
  let bitgetApiErrorMessage = '';
  let bitgetApiHttpStatus = null;
  let bitgetApiContentType = '';
  let bitgetEgressBlocked = false;
  if (liveMode && exchangeCredentialsConfigured) {
    try {
      const requestPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
      const headers = await bitgetHeaders({
        apiKey: env.BITGET_API_KEY,
        apiSecret: env.BITGET_SECRET_KEY,
        passphrase: env.BITGET_API_PASSPHRASE,
        method: 'GET',
        requestPath,
      });
      const response = await bitgetFetch(env, fetchImpl)(`${configuredBitgetBase}${requestPath}`, { headers });
      const responseText = await response.text();
      let payload = null;
      try { payload = JSON.parse(responseText); } catch { /* non-JSON gateway response */ }
      bitgetApiAuthenticated = response.ok && payload?.code === '00000' && Array.isArray(payload.data);
      bitgetApiHttpStatus = response.status;
      bitgetEgressBlocked = isEgressBlock(response.status, payload);
      bitgetApiContentType = response.headers.get('content-type') || '';
      bitgetApiErrorCode = bitgetApiAuthenticated ? '00000' : String(payload?.code || (response.ok ? 'unexpected_response' : `http_${response.status}`));
      bitgetApiErrorMessage = String(payload?.msg || payload?.message || responseText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 180);
    } catch (error) {
      bitgetApiAuthenticated = false;
      bitgetApiErrorCode = ['AbortError', 'TimeoutError'].includes(error?.name) ? 'request_timeout' : 'network_or_signing_error';
      bitgetApiErrorMessage = String(error?.name || 'request_failed').slice(0, 80);
    }
  }
  const blockers = [];
  if (!liveMode) blockers.push('Server live mode is off (TRADING_MODE=live and LIVE_TRADING_ENABLED=true).');
  if (!allowlistConfigured) blockers.push('LIVE_TRADING_UIDS is empty (set a Firebase UID or * to authorize Live trading).');
  if (!bitgetCredentialsConfigured) blockers.push('Bitget API key, secret or passphrase is missing.');
  if (!bitgetProductionEndpoint) blockers.push('BITGET_BASE_URL is not a Bitget production endpoint.');
  if (bitgetEgressBlocked) blockers.push('Bitget is refusing requests from Cloudflare; turn on Device execution in the app; the Worker region is set in wrangler.toml (see docs/BITGET_CONNECTIVITY.md).');
  else if (liveMode && exchangeCredentialsConfigured && !bitgetApiAuthenticated) blockers.push(`Bitget authentication failed (${bitgetApiErrorCode}).`);

  return {
    blockers,
    bitgetRoute: 'direct',
    bitgetEgressBlocked,
    // The server's policy gates work, only its path to Bitget does not: the app may submit approved orders itself.
    liveExecutionReady: liveMode && allowlistConfigured && exchangeCredentialsConfigured && bitgetApiAuthenticated,
    liveMode,
    liveExchange: 'bitget',
    allowlistConfigured,
    bitgetCredentialsConfigured,
    bitgetProductionEndpoint,
    bitgetApiAuthenticated,
    bitgetApiErrorCode,
    bitgetApiErrorMessage,
    bitgetApiHttpStatus,
    bitgetApiContentType,
    exchangeCredentialsConfigured,
  };
}

export async function onRequestGet({ env, request }) {
  const readiness = await liveReadiness(env);
  const body = {
    ok: true,
    service: 'jp-sigma-fx-api',
    tradingMode: readiness.liveMode ? 'live' : 'paper',
    ...readiness,
    authConfigured: Boolean(env.FIREBASE_PROJECT_ID),
    ledger: await ledgerStatus(env),
    tradedSymbols: TRADING_SYMBOLS,
    accountCountry: ACCOUNT_COUNTRY,
    goldStrategyState: await goldStateStatus(env),
    goldSchedulerConfigured: Boolean(env.GOLD_SCHEDULER_TOKEN && env.GOLD_SCHEDULER_TOKEN.length >= 32),
    marketContextConfigured: Boolean(env.TWELVE_DATA_API_KEY),
    finnhubConfigured: Boolean(env.FINNHUB_API_KEY),
    coinMarketCalConfigured: Boolean(env.COINMARKETCAL_API_KEY),
    liveGoldOwner: riskPolicyFromEnv(env).goldOwner,
    goldAutoExecute: String(env.GOLD_AUTO_EXECUTE ?? 'true').trim().toLowerCase() !== 'false',
    executionPolicy: riskPolicyFromEnv(env),
    automatedSessions: ['LONDON', 'NEW_YORK'],
    stopLossEnabled: stopLossEnabled(env),
    trailingProtection: stopLossEnabled(env) ? 'trailing_profit_stop_loss_only' : 'take_profit_only',
    tpslGuardianEnabled: stopLossEnabled(env) && env.DEPT_GUARD_ENABLED === 'true' && readiness.liveMode,
    tpslArmPct: Number(env.DEPT_GUARD_ARM_PCT || 0.4),
    tpslTrailPct: Number(env.DEPT_GUARD_TRAIL_PCT || 0.25),
  };
  // Only looked up when something needs explaining: the server is blocked, or a probe was asked for.
  if (readiness.bitgetEgressBlocked) body.egress = await egressLocation(request);
  // Opt-in connectivity diagnostic (GET /api/health?probe=bitget): never runs unless requested, and is rate limited.
  let wantsProbe = false;
  try { wantsProbe = Boolean(request?.url) && new URL(request.url).searchParams.get('probe') === 'bitget'; } catch { /* ignore */ }
  if (wantsProbe) {
    body.bitgetConnectivity = rateLimit(`hp:${clientKey(request)}`, 6, 60_000)
      ? await probeBitget(env, { fetchImpl: bitgetFetch(env) })
      : { error: 'rate_limited' };
    if (!body.egress) body.egress = await egressLocation(request);
  }
  return json(body);
}
