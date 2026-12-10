// How a provider failure is treated, how fast each provider may be called, and secret removal for anything reported.
// Shared by the FX candle chain and the daily market-context requests, which spend the same Twelve Data allowance.
import { cooldown, holdUntil } from './feed-breaker.js';

const MINUTE = 60_000;
const nextUtcMidnight = (now) => (Math.floor(now / 86_400_000) + 1) * 86_400_000;

/**
 * `provider` scope stops every request to that provider until `until`; `feed` scope only backs off the one pair/interval.
 */
export function classifyFailure(message, httpStatus, now = Date.now()) {
  const text = String(message || '').toLowerCase();
  const provider = (kind, until) => ({ kind, scope: 'provider', until });
  if (/for the day|per day|daily (api )?(rate )?limit|requests per day|(?:api )?credits?.{0,40}(?:limit|used)|(?:limit|used).{0,40}(?:api )?credits?/.test(text)) return provider('daily_quota', nextUtcMidnight(now));
  if (httpStatus === 429 || /rate limit|too many requests|api credits|call frequency|per minute/.test(text)) return provider('rate_limit', now + MINUTE);
  if (httpStatus === 401 || httpStatus === 403 || /api ?key.*(invalid|incorrect|not valid)|invalid api ?key|apikey.*(invalid|incorrect|missing)|uta_access_denied|credentials/.test(text)) return provider('auth', now + 10 * MINUTE);
  if (/premium endpoint/.test(text)) return provider('plan', now + 6 * 60 * MINUTE);
  return { kind: 'transient', scope: 'feed', until: null };
}

/** Removes credential values and key-like query parameters from provider text before it is logged or returned. */
export function redact(text, env = {}) {
  let out = String(text ?? '');
  for (const [name, value] of Object.entries(env || {})) {
    if (/KEY|SECRET|TOKEN|PASSPHRASE|TWELVE_DATA_API/.test(name) && typeof value === 'string' && value.trim().length >= 4) out = out.split(value.trim()).join('***');
  }
  return out.replace(/(api[_ ]?key(?:\s+as|=|:)\s*)[A-Za-z0-9_-]{6,}/gi, '$1***');
}

const blockKey = (name) => `fxp:${name}`;
export const providerBlock = (name, now = Date.now()) => cooldown(blockKey(name), now);
export const blockProvider = (name, kind, until) => holdUntil(blockKey(name), kind, until);

// Requests allowed per rolling minute (free-plan figures). 0 removes the limit.
const DEFAULT_RPM = { twelve_data: ['FX_TWELVE_DATA_RPM', 8], alpha_vantage: ['FX_ALPHAVANTAGE_RPM', 5], bitget_cfd: ['FX_BITGET_CFD_RPM', 60] };
const spent = new Map();

export function requestsPerMinute(name, env = {}) {
  const [variable, fallback] = DEFAULT_RPM[name] || [null, 0];
  const raw = String(env?.[variable] ?? '').trim();
  const value = Number(raw);
  return raw !== '' && Number.isFinite(value) && value >= 0 ? value : fallback;
}
const recent = (name, now) => (spent.get(name) || []).filter((t) => now - t < MINUTE && t <= now);

/** Counts a request that is going out whatever the budget says (daily context series). */
export function noteRequest(name, now = Date.now()) { spent.set(name, [...recent(name, now), now]); }

/** True and counted when the provider still has budget this minute. */
export function takeBudget(name, env, now = Date.now()) {
  const limit = requestsPerMinute(name, env);
  if (limit > 0 && recent(name, now).length >= limit) return false;
  noteRequest(name, now);
  return true;
}
export const resetProviderPolicy = () => spent.clear();
