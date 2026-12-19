// How a provider failure is treated, how fast the provider may be called, and secret removal for anything reported.
// Shared by the candle feed and the daily market-context requests. Bitget is the only market-data provider.
import { cooldown, holdUntil } from './feed-breaker.js';

const MINUTE = 60_000;
const nextUtcMidnight = (now) => (Math.floor(now / 86_400_000) + 1) * 86_400_000;

/**
 * `provider` scope stops every request to that provider until `until`; `feed` scope only backs off the one pair/interval;
 * `symbol` scope is a pair the provider does not serve, held for hours and not counted against health.
 */
export function classifyFailure(message, httpStatus, now = Date.now()) {
  const text = String(message || '').toLowerCase();
  const provider = (kind, until) => ({ kind, scope: 'provider', until });
  if (/for the day|per day|daily (api )?(rate )?limit|requests per day|(?:api )?credits?.{0,40}(?:limit|used)|(?:limit|used).{0,40}(?:api )?credits?/.test(text)) return provider('daily_quota', nextUtcMidnight(now));
  if (/symbol/.test(text) && /not found|missing|invalid|unsupported|not supported|not available|available (?:starting )?with|upgrade|grow|pro plan|figi|does not exist|removed/.test(text) && !/api ?key/.test(text)) return { kind: 'unsupported_symbol', scope: 'symbol', until: now + 6 * 60 * MINUTE };
  if (httpStatus === 429 || /rate limit|too many requests|api credits|call frequency|per minute/.test(text)) return provider('rate_limit', now + MINUTE);
  if (httpStatus === 401 || httpStatus === 403 || /api ?key.*(invalid|incorrect|not valid)|invalid api ?key|apikey.*(invalid|incorrect|missing)|uta_access_denied|credentials/.test(text)) return provider('auth', now + 10 * MINUTE);
  if (/premium endpoint/.test(text)) return provider('plan', now + 6 * 60 * MINUTE);
  return { kind: 'transient', scope: 'feed', until: null };
}

/** Removes credential values and key-like query parameters from provider text before it is logged or returned. */
export function redact(text, env = {}) {
  let out = String(text ?? '');
  for (const [name, value] of Object.entries(env || {})) {
    if (/KEY|SECRET|TOKEN|PASSPHRASE/.test(name) && typeof value === 'string' && value.trim().length >= 4) out = out.split(value.trim()).join('***');
  }
  return out.replace(/(api[_ ]?key(?:\s+as|=|:)\s*)[A-Za-z0-9_-]{6,}/gi, '$1***');
}

const blockKey = (name) => `fxp:${name}`;
export const providerBlock = (name, now = Date.now()) => cooldown(blockKey(name), now);
export const blockProvider = (name, kind, until) => holdUntil(blockKey(name), kind, until);

// Requests allowed per rolling minute. Bitget's public market-data limit is far higher; this bounds one deployment's share
// of it. 0 removes the limit.
const DEFAULT_RPM = { bitget_futures: ['FX_BITGET_RPM', 300] };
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

// ---- Measured provider health and adaptive order ---------------------------------------------------------------------
// The provider's recent success rate and response time are tracked as exponentially weighted averages and reported by the
// feed-health endpoint. With one provider the order never changes; the ranking is kept so a second Bitget source could be
// added without touching callers. FX_ADAPTIVE_PROVIDER_ORDER=false keeps the configured order.
const HEALTH_ALPHA = 0.2;
const MIN_SAMPLES = 5;
const DEMOTE_BELOW = 0.5;
const health = new Map();   // name -> { samples, success, latencyMs, lastAt }

export function noteProviderResult(name, ok, latencyMs, now = Date.now()) {
  const h = health.get(name) || { samples: 0, success: 1, latencyMs: null, lastAt: 0 };
  h.samples += 1;
  h.success = h.success + HEALTH_ALPHA * ((ok ? 1 : 0) - h.success);
  if (ok && Number.isFinite(latencyMs) && latencyMs >= 0) h.latencyMs = h.latencyMs == null ? latencyMs : h.latencyMs + HEALTH_ALPHA * (latencyMs - h.latencyMs);
  h.lastAt = now;
  health.set(name, h);
}

export function providerHealth(name) {
  const h = health.get(name);
  return h ? { samples: h.samples, successRate: Number(h.success.toFixed(3)), latencyMs: h.latencyMs == null ? null : Math.round(h.latencyMs), lastAt: h.lastAt } : null;
}

const healthy = (name) => { const h = health.get(name); return !h || h.samples < MIN_SAMPLES || h.success >= DEMOTE_BELOW; };

/** The configured order with providers that keep failing moved behind healthier ones. */
export function rankProviders(names, env = {}) {
  if (String(env?.FX_ADAPTIVE_PROVIDER_ORDER ?? 'true').trim().toLowerCase() === 'false') return [...names];
  return [...names.filter(healthy), ...names.filter((n) => !healthy(n))];
}

export const resetProviderHealth = () => health.clear();
