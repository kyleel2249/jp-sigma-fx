import { stopLossEnabled } from '../_lib/stop-policy.js';
import { autoEntryWindow } from '../_lib/session-intelligence.js';
import { clientKey, json, rateLimit } from '../_lib/http.js';
import { ledgerHealthStatus } from '../_lib/ledger.js';
import { requireUser } from '../_lib/auth.js';
import { probeBitget } from '../_lib/bitget-net.js';
import { bitgetFetch } from '../_lib/bitget.js';
import { riskPolicyFromEnv } from '../_lib/risk.js';
import { ACCOUNT_COUNTRY, egressLocation } from '../_lib/regions.js';
import { d1UsageSnapshot } from '../_lib/d1-guard.js';
import { TRADING_SYMBOLS } from '../_lib/trading-universe.js';

export async function forexStrategyStateStatus(env) {
  if (!env?.LEDGER_DB || typeof env.LEDGER_DB.prepare !== 'function') return { status: 'not_bound', reason: 'd1_binding_missing' };
  try {
    // execution_status is added to strategy_signals by migration 0003.
    await env.LEDGER_DB.prepare('SELECT agent_id, state_json FROM strategy_state LIMIT 1').first();
    await env.LEDGER_DB.prepare('SELECT decision, execution_status FROM strategy_signals LIMIT 1').first();
    return { status: 'ready', reason: null };
  } catch (error) {
    const message = String(error?.message || error || '').toLowerCase();
    if (error?.code === 'd1_read_budget' && error?.reason === 'exhausted') return { status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted' };
    if (/no such table|no such column|has no column/.test(message)) {
      return { status: 'migration_missing', reason: /column/.test(message) ? 'schema_column_missing' : 'schema_table_missing' };
    }
    if (/exceeded d1|daily row.*limit|7500/.test(message)) return { status: 'quota_exhausted', reason: 'd1_daily_quota_exhausted' };
    return { status: 'unreachable', reason: 'd1_query_failed' };
  }
}

export async function liveReadiness(env, fetchImpl = fetch) {
  const liveMode = env.TRADING_MODE === 'live' && env.LIVE_TRADING_ENABLED === 'true';
  const allowlist = String(env.LIVE_TRADING_UIDS || '').split(',').map((uid) => uid.trim()).filter(Boolean);
  const wildcardAllowlist = allowlist.includes('*');
  // Live server execution requires explicit Firebase UIDs. A wildcard is deliberately fail-closed.
  const allowlistConfigured = allowlist.length > 0 && !wildcardAllowlist;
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
      const probe = await probeBitget(env, { fetchImpl });
      bitgetApiAuthenticated = probe.signed.authenticated === true;
      bitgetApiHttpStatus = probe.signed.httpStatus ?? null;
      bitgetApiContentType = probe.signed.contentType || '';
      bitgetEgressBlocked = probe.signed.failure?.reason === 'edge_blocked' || probe.publicFailure?.reason === 'edge_blocked';
      bitgetApiErrorCode = bitgetApiAuthenticated ? '00000' : String(probe.signed.code || probe.publicCode || (probe.publicHttpStatus ? `http_${probe.publicHttpStatus}` : '') || probe.signed.failure?.reason || probe.publicFailure?.reason || 'unexpected_response');
      bitgetApiErrorMessage = bitgetApiAuthenticated ? '' : String(probe.signed.failure?.action || probe.publicFailure?.action || probe.signed.failure?.reason || 'UTA v3 authentication failed').slice(0, 180);
    } catch (error) {
      bitgetApiAuthenticated = false;
      bitgetApiErrorCode = ['AbortError', 'TimeoutError'].includes(error?.name) ? 'request_timeout' : 'network_or_signing_error';
      bitgetApiErrorMessage = String(error?.name || 'request_failed').slice(0, 80);
    }
  }
  const blockers = [];
  if (!liveMode) blockers.push('Server live mode is off (TRADING_MODE=live and LIVE_TRADING_ENABLED=true).');
  if (!allowlistConfigured) blockers.push(wildcardAllowlist ? 'LIVE_TRADING_UIDS contains *; configure explicit Firebase UIDs to authorize server Live trading.' : 'LIVE_TRADING_UIDS is empty; configure explicit Firebase UIDs to authorize server Live trading.');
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
    wildcardAllowlist,
    allowlistPolicy: allowlistConfigured ? 'explicit_uids' : (wildcardAllowlist ? 'wildcard_rejected' : 'missing'),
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

export function isLiveUidAuthorized(env, uid) {
  if (!uid) return false;
  const allowed = String(env?.LIVE_TRADING_UIDS || '').split(',').map((value) => value.trim()).filter(Boolean);
  return allowed.length > 0 && !allowed.includes('*') && allowed.includes(uid);
}

export async function onRequestGet({ env, request }) {
  // Public endpoint that can trigger a signed Bitget request: throttle it so it cannot be used to exhaust the exchange's rate limit.
  if (request && !rateLimit(`health:${clientKey(request)}`, 30, 60_000)) {
    return json({ ok: false, error: 'rate_limited' }, 429);
  }
  const readiness = await liveReadiness(env);
  let liveUserAuthorized = false;
  if (request?.headers.get('authorization')?.startsWith('Bearer ')) {
    const caller = await requireUser(request, env);
    liveUserAuthorized = isLiveUidAuthorized(env, caller?.uid);
  }
  const [ledgerHealth, forexStrategyHealth] = await Promise.all([ledgerHealthStatus(env), forexStrategyStateStatus(env)]);
  const body = {
    ok: true,
    service: 'jp-sigma-fx-api',
    tradingMode: readiness.liveMode ? 'live' : 'paper',
    ...readiness,
    // Never return the allowlist itself; this boolean is specific to the authenticated caller.
    liveUserAuthorized,
    authConfigured: Boolean(env.FIREBASE_PROJECT_ID),
    ledger: ledgerHealth.status,
    ledgerDiagnostic: ledgerHealth,
    tradedSymbols: TRADING_SYMBOLS,
    accountCountry: ACCOUNT_COUNTRY,
    forexStrategyState: forexStrategyHealth.status,
    forexStrategyDiagnostic: forexStrategyHealth,
    // Legacy alias retained for older clients.
    goldStrategyState: forexStrategyHealth.status,
    // From the guard's in-memory counts: reading it costs no D1 rows. Full detail: GET /api/d1-usage (signed in).
    d1: (({ level, estimatedReadsToday, dailyBudget, shedStartsAt, freeTierReadLimit, budgetUsedPct, nextResetUtc, exhaustedUntil }) => ({
      level, estimatedReadsToday, dailyBudget, shedStartsAt, freeTierReadLimit, budgetUsedPct, nextResetUtc, exhaustedUntil,
    }))(d1UsageSnapshot(env)),
    // The scheduler no longer uses a token, so it is always ready from the server's side. The field name is kept for clients that read it.
    goldSchedulerConfigured: true,
    marketContextConfigured: Boolean(env.TWELVE_DATA_API_KEY),
    finnhubConfigured: Boolean(env.FINNHUB_API_KEY),
    coinMarketCalConfigured: Boolean(env.COINMARKETCAL_API_KEY),
    liveGoldOwner: riskPolicyFromEnv(env).goldOwner,
    // Retest agents never auto-execute on the server. Field names are kept for the deployment check in CI.
    goldAutoExecute: false,
    automatedInstrumentPolicy: 'forex_only',
    nonForexAutoEntriesEnabled: false,
    executionPolicy: riskPolicyFromEnv(env),
    automatedSessions: ['LONDON', 'NEW_YORK'],
    autoEntry: autoEntryWindow(),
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
