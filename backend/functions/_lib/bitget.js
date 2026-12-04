// Single place for outbound Bitget traffic.
// Bitget's edge can refuse requests coming from Cloudflare (HTTP 403 {"cloudflare":"block"}). When BITGET_RELAY_URL and
// BITGET_RELAY_TOKEN are configured, every Bitget request is carried by the self-hosted relay in /relay instead.
// Signatures cover only timestamp, method, path and body, so changing the host does not invalidate them.

const BITGET_HOSTS = new Set(['api.bitget.com', 'capi.bitget.com']);
export const RELAY_TOKEN_HEADER = 'x-relay-token';
export const BITGET_TIMEOUT_MS = 12_000;

/** Returns { base, token } for a usable relay, null when none is configured, or { error } when it is misconfigured. */
export function relayConfig(env) {
  const raw = String(env?.BITGET_RELAY_URL || '').trim();
  if (!raw) return null;
  const token = String(env?.BITGET_RELAY_TOKEN || '').trim();
  let url;
  try { url = new URL(raw); } catch { return { error: 'invalid_bitget_relay_url' }; }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return { error: 'invalid_bitget_relay_url' };
  if (token.length < 32) return { error: 'bitget_relay_token_missing_or_short' };
  return { base: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, token };
}

/**
 * Wraps fetch for Bitget URLs: adds a timeout and routes through the relay when configured. Other URLs pass through.
 * A misconfigured relay throws before anything is sent, rather than silently using the blocked direct path.
 */
export function bitgetFetch(env, fetchImpl = fetch) {
  return async (input, init = {}) => {
    let url;
    try { url = new URL(String(input)); } catch { return fetchImpl(input, init); }
    if (!BITGET_HOSTS.has(url.hostname)) return fetchImpl(input, init);
    const options = { ...init, signal: init.signal || AbortSignal.timeout(BITGET_TIMEOUT_MS) };
    const relay = relayConfig(env);
    if (!relay) return fetchImpl(input, options);
    if (relay.error) throw new Error(relay.error);
    delete options.cf; // edge caching options do not apply to the relay
    options.headers = { ...(init.headers || {}), [RELAY_TOKEN_HEADER]: relay.token };
    options.redirect = 'error';
    return fetchImpl(`${relay.base}${url.pathname}${url.search}`, options);
  };
}

/** True when the answer is the edge refusing the caller, so the request never reached Bitget's trading API. */
export function isEgressBlock(status, payload) {
  return status === 403 && String(payload?.cloudflare || '').toLowerCase() === 'block';
}

/** Decimal places needed to print multiples of a step. */
function decimalsOf(step) {
  const s = step.toFixed(12).replace(/0+$/, '');
  return s.endsWith('.') ? 0 : s.length - s.indexOf('.') - 1;
}

/** Order size rounded DOWN to the contract's size multiplier without binary floating point loss. */
export function floorSize(rawSize, multiplier, volumePlace) {
  const units = Math.floor(rawSize / multiplier + 1e-9);
  return Number((units * multiplier).toFixed(Math.max(volumePlace, decimalsOf(multiplier))));
}

/** Price rounded to the nearest valid tick: priceEndStep units of 10^-pricePlace. */
export function priceToTick(price, pricePlace, priceEndStep) {
  const endStep = Number(priceEndStep) > 0 ? Number(priceEndStep) : 1;
  const tick = endStep / 10 ** pricePlace;
  return (Math.round(price / tick) * tick).toFixed(pricePlace);
}
