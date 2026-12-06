// Read-only Bitget account history for the app's Live ledger: fills (unique trade ids), account bills (funding, fees,
// transfers), account figures and open positions. The exchange's JSON is returned unchanged inside { ok, payload } so the
// app parses it with the same code whether it called Bitget directly or came through here.
import { clientKey, corsHeaders, error, json, log, rateLimit } from './http.js';
import { requireUser } from './auth.js';
import { bitgetHeaders } from './sign.js';
import { bitgetFetch } from './bitget.js';
import { resolveBitgetBaseUrl, resolveExecution } from '../api/orders.js';

const DIGITS = /^\d{1,20}$/;

export const HISTORY_KINDS = {
  fills: { path: '/api/v2/mix/order/fill-history', fixed: 'productType=USDT-FUTURES', allowed: ['startTime', 'endTime', 'limit', 'idLessThan'] },
  bills: { path: '/api/v2/mix/account/bill', fixed: 'productType=USDT-FUTURES', allowed: ['startTime', 'endTime', 'limit', 'idLessThan', 'coin'] },
  account: { path: '/api/v2/mix/account/accounts', fixed: 'productType=USDT-FUTURES', allowed: [] },
  positions: { path: '/api/v2/mix/position/all-position', fixed: 'productType=USDT-FUTURES', allowed: ['marginCoin'] },
};

/** Builds the exact Bitget request path from whitelisted, validated parameters only. */
export function buildHistoryPath(kind, searchParams) {
  const spec = HISTORY_KINDS[kind];
  if (!spec) return { ok: false, error: 'unknown_history_kind' };
  const parts = [spec.fixed];
  for (const name of spec.allowed) {
    const value = searchParams.get(name);
    if (value === null || value === '') continue;
    if (name === 'coin' || name === 'marginCoin') {
      if (value !== 'USDT') return { ok: false, error: `invalid_${name}` };
    } else if (name === 'limit') {
      if (!DIGITS.test(value) || Number(value) < 1 || Number(value) > 100) return { ok: false, error: 'invalid_limit' };
    } else if (!DIGITS.test(value)) {
      return { ok: false, error: `invalid_${name}` };
    }
    parts.push(`${name}=${value}`);
  }
  return { ok: true, path: `${spec.path}?${parts.join('&')}` };
}

export async function handleHistory(kind, { request, env }) {
  const cors = corsHeaders(request, env);
  if (!rateLimit(`hist:${clientKey(request)}`, 120, 60_000)) return error(429, 'rate_limited');
  const auth = await requireUser(request, env);
  if (auth.error) return error(401, auth.error);

  const decision = resolveExecution(env, 'live', auth.uid);
  if (decision.denied) return json({ ok: false, error: decision.denied, message: decision.message }, decision.status, cors);
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) {
    return json({ ok: false, error: 'bitget_credentials_not_configured' }, 503, cors);
  }
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return json({ ok: false, error: endpoint.error }, 503, cors);

  const built = buildHistoryPath(kind, new URL(request.url).searchParams);
  if (!built.ok) return json({ ok: false, error: built.error }, 400, cors);
  try {
    const headers = await bitgetHeaders({
      apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
      passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath: built.path,
    });
    const response = await bitgetFetch(env)(`${endpoint.base}${built.path}`, { headers });
    const payload = await response.json().catch(() => null);
    if (!payload || typeof payload !== 'object') return json({ ok: false, error: 'bitget_history_unavailable' }, 502, cors);
    if (!response.ok || payload.code !== '00000') {
      return json({ ok: false, error: `bitget_${payload.code || response.status}`, message: String(payload.msg || '') }, 502, cors);
    }
    return json({ ok: true, payload }, 200, cors);
  } catch (e) {
    log('history_failed', { uid: auth.uid, kind, message: String(e.message || e) });
    return json({ ok: false, error: 'exchange_unreachable' }, 502, cors);
  }
}

export function historyOptions({ request, env }) {
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}
