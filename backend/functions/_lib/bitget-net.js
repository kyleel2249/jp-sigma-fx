// Cloudflare Workers -> Bitget UTA connectivity helpers: bounded requests, safe GET retries,
// failure classification and a read-only UTA v3 connectivity probe. No secrets are ever returned.
import { bitgetHeaders } from './sign.js';

const UA = 'JP-SIGMA-FX/1.1 (+https://github.com/kyleel2249/jp-sigma-fx)';
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const TRUSTED_BASES = ['https://api.bitget.com', 'https://capi.bitget.com'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * fetch with a hard timeout. GET requests are retried on network errors and 429/502/503/504.
 * Non-GET requests (orders, leverage changes) are NEVER retried: an ambiguous order must be reconciled, not resent.
 */
export async function bitgetFetch(url, init = {}, { timeoutMs = 8000, retries = 2, fetchImpl } = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  const attempts = method === 'GET' ? Math.max(0, retries) + 1 : 1;
  let lastError;
  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const send = fetchImpl || globalThis.fetch;
      const response = await send(url, {
        ...init,
        headers: { accept: 'application/json', 'user-agent': UA, ...(init.headers || {}) },
        signal: controller.signal,
      });
      if (method === 'GET' && RETRY_STATUS.has(response?.status) && i < attempts - 1) {
        await sleep(150 * (i + 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (i < attempts - 1) await sleep(150 * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/** Maps a Bitget/edge failure to a cause and the action that fixes it. Returns null on success. */
export function classifyBitgetFailure({ httpStatus, code, contentType } = {}) {
  const c = String(code ?? '');
  const type = String(contentType || '').toLowerCase();
  if (c === '00000') return null;
  if (c === '40018') return { reason: 'api_key_ip_whitelist', action: 'The API key is bound to an IP whitelist. Cloudflare egress IPs are shared and rotate, so remove the whitelist on the Bitget key (keep trade/read permissions, withdrawal off).' };
  if (c === '40009') return { reason: 'signature_rejected', action: 'Re-enter BITGET_API_KEY, BITGET_SECRET_KEY and BITGET_API_PASSPHRASE as three separate secrets with no stray characters.' };
  if (c === '40008') return { reason: 'timestamp_rejected', action: 'Request timestamp is outside the exchange tolerance; check clockSkewMs in the probe.' };
  if (['40012', '40006', '40037', '40001', '40002', '40003'].includes(c)) return { reason: 'credentials_rejected', action: 'Bitget rejected the key, secret or passphrase. Re-create the key and update the Cloudflare secrets.' };
  if (c === '40014') return { reason: 'key_permission_missing', action: 'Enable the required read/trade permissions on the Bitget API key.' };
  if (c === '40084') return { reason: 'uta_account_or_endpoint_mismatch', action: 'Bitget rejected this request with 40084. Confirm the account is fully migrated to UTA, the request uses the UTA v3 endpoint, and the API key has the required UTA read permissions. Existing keys should gain UTA access after migration; only replace the key if the required permissions remain unavailable. Keep withdrawals disabled.' };
  if (Number(httpStatus) === 429 || c === '429') return { reason: 'rate_limited', action: 'Bitget is rate limiting; reduce request frequency.' };
  if ([403, 451].includes(Number(httpStatus)) && (!c || type.includes('html'))) return { reason: 'edge_blocked', action: 'The Bitget edge refused the request before the API (non-JSON 403/451). Cloudflare egress may be geo/WAF blocked: check the placement region in wrangler.toml (docs/BITGET_CONNECTIVITY.md) or use Device execution in the app.' };
  if (Number(httpStatus) >= 500) return { reason: 'bitget_unavailable', action: 'Bitget returned a server error; retry later.' };
  return { reason: 'unexpected_response', action: 'Unexpected response from Bitget; inspect httpStatus and code.' };
}

async function readJson(response) {
  const text = await response.text();
  try { return { text, payload: JSON.parse(text) }; } catch { return { text, payload: null }; }
}

/** Read-only probe: public reachability + latency + clock skew, then (if keys exist) a signed read-only call. */
export async function probeBitget(env, { fetchImpl } = {}) {
  const base = String(env.BITGET_BASE_URL || 'https://api.bitget.com');
  const out = { base, publicReachable: false, publicLatencyMs: null, clockSkewMs: null, signed: { configured: false, authenticated: false } };
  if (!TRUSTED_BASES.includes(base)) { out.error = 'untrusted_bitget_base_url'; return out; }

  const started = Date.now();
  try {
    const response = await bitgetFetch(`${base}/api/v2/public/time`, {}, { timeoutMs: 6000, retries: 1, fetchImpl });
    const { payload } = await readJson(response);
    out.publicLatencyMs = Date.now() - started;
    out.publicHttpStatus = response.status;
    out.publicCode = String(payload?.code ?? '');
    out.publicReachable = Boolean(response.ok && payload?.code === '00000');
    const serverTime = Number(payload?.data?.serverTime);
    if (Number.isFinite(serverTime)) out.clockSkewMs = Date.now() - serverTime;
    if (!out.publicReachable) {
      out.publicFailure = classifyBitgetFailure({ httpStatus: response.status, code: payload?.code, contentType: response.headers?.get?.('content-type') });
    }
  } catch (error) {
    out.publicFailure = { reason: error?.name === 'AbortError' ? 'timeout' : 'network_error', action: 'Worker could not reach Bitget. Check Cloudflare placement/outbound restrictions.' };
  }

  const configured = Boolean(env.BITGET_API_KEY && env.BITGET_SECRET_KEY && env.BITGET_API_PASSPHRASE);
  out.signed.configured = configured;
  if (configured && out.publicReachable) {
    try {
      const requestPath = '/api/v3/account/settings';
      const headers = await bitgetHeaders({
        apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY,
        passphrase: env.BITGET_API_PASSPHRASE, method: 'GET', requestPath,
      });
      const response = await bitgetFetch(`${base}${requestPath}`, { headers }, { timeoutMs: 8000, retries: 1, fetchImpl });
      const { payload } = await readJson(response);
      out.signed.httpStatus = response.status;
      out.signed.contentType = response.headers?.get?.('content-type') || '';
      out.signed.code = String(payload?.code ?? `http_${response.status}`);
      out.signed.authenticated = Boolean(response.ok && payload?.code === '00000' && payload.data && typeof payload.data === 'object');
      if (!out.signed.authenticated) {
        out.signed.failure = classifyBitgetFailure({ httpStatus: response.status, code: payload?.code, contentType: response.headers?.get?.('content-type') });
      }
    } catch (error) {
      out.signed.failure = { reason: error?.name === 'AbortError' ? 'timeout' : 'network_or_signing_error', action: 'Signed request did not complete.' };
    }
  }
  return out;
}
