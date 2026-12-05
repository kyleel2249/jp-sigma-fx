// Single place for outbound Bitget traffic.
// Bitget's edge can refuse requests coming from Cloudflare (HTTP 403 {"cloudflare":"block"}), and not consistently: the
// same deployment can be accepted on one request and refused on the next. A direct call refused that way is repeated, first
// on Bitget's other documented REST host. The edge refuses before the trading API, so nothing was executed and repeating
// it (including a POST) cannot duplicate an order. When BITGET_RELAY_URL and BITGET_RELAY_TOKEN are configured, every
// Bitget request is carried by the relay in /relay instead.
// Signatures cover only timestamp, method, path and body, so changing the host does not invalidate them.

const BITGET_HOSTS = new Set(['api.bitget.com', 'capi.bitget.com']);
export const RELAY_TOKEN_HEADER = 'x-relay-token';
export const BITGET_TIMEOUT_MS = 12_000;
/** Total direct attempts while the edge keeps refusing. */
export const EDGE_ATTEMPTS = 3;
export const EDGE_RETRY_DELAY_MS = 150;

/** The other documented Bitget REST host. */
export const alternateBitgetHost = (hostname) => (hostname === 'api.bitget.com' ? 'capi.bitget.com' : 'api.bitget.com');

/**
 * Whether a refused call may be sent again. The edge block is safe for any method. A 403 carrying no Bitget result code
 * (seen on deploy probes, followed by acceptance seconds later) has an unknown origin, so only reads are repeated.
 */
async function repeatable(response, method) {
  if (response?.status !== 403 || typeof response.clone !== 'function') return false;
  const payload = await response.clone().json().catch(() => null);
  return isEgressBlock(response.status, payload) || (method === 'GET' && !payload?.code);
}

/**
 * Direct call with refusal retries (see repeatable). Every other answer is returned as is and a first
 * attempt that throws is never repeated. Each repeat gets a fresh timeout unless the caller supplied its own signal.
 */
async function directFetch(url, input, init, fetchImpl) {
  const options = () => ({ ...init, signal: init.signal || AbortSignal.timeout(BITGET_TIMEOUT_MS) });
  const method = String(init.method || 'GET').toUpperCase();
  const first = await fetchImpl(input, options());
  let last = first;
  for (let attempt = 1; attempt < EDGE_ATTEMPTS && await repeatable(last, method); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, EDGE_RETRY_DELAY_MS * (attempt - 1)));
    const target = new URL(url);
    if (attempt % 2 === 1) target.hostname = alternateBitgetHost(url.hostname);
    try {
      last = await fetchImpl(target.toString(), options());
    } catch (error) {
      // A blocked read stays "blocked". A write whose repeat was lost has an unknown outcome and must surface as such.
      if (method === 'GET') return first;
      throw error;
    }
  }
  return last;
}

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
    const relay = relayConfig(env);
    if (!relay) return directFetch(url, input, init, fetchImpl);
    if (relay.error) throw new Error(relay.error);
    const options = { ...init, signal: init.signal || AbortSignal.timeout(BITGET_TIMEOUT_MS) };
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
