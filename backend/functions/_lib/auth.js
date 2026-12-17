// Open access: no sign-in is required anywhere in the API.
// Every request is attributed to one operator identity (DEFAULT_USER_ID, default "operator"). A valid Firebase ID token is
// still honoured when an older app build sends one, so data saved under that account stays reachable, but a missing,
// expired or unrecognised token never blocks a request.
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let jwksCache = { keys: null, exp: 0, fetchedAt: 0 };
const JWKS_MIN_REFETCH_MS = 60_000;

export async function fetchGoogleJwks(fetchImpl = fetch, now = Date.now()) {
  if (jwksCache.keys && now < jwksCache.exp) return jwksCache.keys;
  const res = await fetchImpl(JWKS_URL);
  if (!res.ok) throw new Error('jwks_fetch_failed');
  const body = await res.json();
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
  jwksCache = { keys: body.keys, exp: now + (maxAge ? Number(maxAge[1]) * 1000 : 3600_000), fetchedAt: now };
  return body.keys;
}

export function resetJwksCache() {
  jwksCache = { keys: null, exp: 0, fetchedAt: 0 };
}

function b64urlToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodePart(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

/**
 * Verifies a Firebase ID token. Returns { uid, claims } or throws Error(code).
 * @param {string} token
 * @param {{projectId: string, getKeys?: () => Promise<object[]>, now?: number}} opts
 */
export async function verifyFirebaseIdToken(token, { projectId, getKeys = fetchGoogleJwks, now = Date.now() }) {
  if (!projectId) throw new Error('project_not_configured');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('malformed_token');
  let header, claims;
  try {
    header = decodePart(parts[0]);
    claims = decodePart(parts[1]);
  } catch {
    throw new Error('malformed_token');
  }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('bad_header');

  let keys = await getKeys();
  let jwk = keys.find((k) => k.kid === header.kid);
  // Google rotates signing keys; a cached key set can lag behind. Refresh once, at most every minute, so random
  // kids cannot turn every request into an upstream fetch.
  if (!jwk && getKeys === fetchGoogleJwks && now - jwksCache.fetchedAt >= JWKS_MIN_REFETCH_MS) {
    resetJwksCache();
    keys = await getKeys();
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('unknown_key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw new Error('bad_signature');

  const nowSec = Math.floor(now / 1000);
  if (claims.aud !== projectId) throw new Error('bad_audience');
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('bad_issuer');
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) throw new Error('expired');
  if (typeof claims.iat !== 'number' || claims.iat > nowSec + 60) throw new Error('bad_iat');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('bad_subject');
  return { uid: claims.sub, claims };
}

/** The identity every request without a recognised token runs as. Set DEFAULT_USER_ID to keep data saved under an existing UID. */
export function defaultUserId(env) {
  return String(env?.DEFAULT_USER_ID || '').trim() || 'operator';
}

/** Never returns an error: callers' `if (auth.error)` branches stay in place but are no longer reachable. */
export async function requireUser(request, env) {
  const h = request?.headers?.get('authorization') || '';
  const m = /^Bearer (.+)$/.exec(h);
  if (m && env?.FIREBASE_PROJECT_ID) {
    try {
      return await verifyFirebaseIdToken(m[1], { projectId: env.FIREBASE_PROJECT_ID });
    } catch {
      // An unrecognised token (including the app's local session token) simply means open access.
    }
  }
  return { uid: defaultUserId(env), claims: {}, open: true };
}
