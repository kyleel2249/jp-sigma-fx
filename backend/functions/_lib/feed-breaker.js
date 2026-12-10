// Failure cooldowns and log suppression, so a dead feed produces one clear error and a bounded number of retries
// instead of thousands of identical failures. State lives in the isolate; a cold start simply allows one fresh attempt.
const state = new Map();

export const BREAKER = Object.freeze({ baseMs: 30_000, maxMs: 600_000, reportEveryMs: 900_000 });

/** Null when a request may be made; otherwise how long the caller must wait and the last reason. */
export function cooldown(key, now = Date.now()) {
  const s = state.get(key);
  if (!s || !s.until || now >= s.until) return null;
  return { retryInMs: s.until - now, reason: s.reason, failures: s.failures };
}

export function recordFailure(key, reason, now = Date.now()) {
  const s = state.get(key) || { failures: 0, suppressed: 0, lastReportAt: 0 };
  s.failures += 1;
  s.reason = reason;
  s.until = now + Math.min(BREAKER.baseMs * 2 ** (s.failures - 1), BREAKER.maxMs);
  state.set(key, s);
  return s;
}

/** Holds `key` for an explicit period, for failures that say when to come back (rate limit, daily quota, bad key). */
export function holdUntil(key, reason, until) {
  const s = state.get(key) || { failures: 0, suppressed: 0, lastReportAt: 0 };
  s.failures += 1;
  s.reason = reason;
  s.until = Math.max(s.until || 0, until);
  state.set(key, s);
  return s;
}

export function recordSuccess(key) { state.delete(key); }

/**
 * True for the first failure of a streak and then at most once per reportEveryMs. `suppressed` counts the repeats that
 * were not reported, so the one line that is logged says how many it stands for.
 */
export function shouldReport(key, now = Date.now()) {
  const s = state.get(key);
  if (!s) return { report: false, suppressed: 0 };
  if (!s.lastReportAt || now - s.lastReportAt >= BREAKER.reportEveryMs) {
    const suppressed = s.suppressed;
    s.lastReportAt = now; s.suppressed = 0;
    return { report: true, suppressed };
  }
  s.suppressed += 1;
  return { report: false, suppressed: s.suppressed };
}

/** Read-only view of every feed that is currently failing, for the feed-health endpoint. */
export function snapshot(now = Date.now()) {
  return [...state.entries()].map(([key, s]) => ({ key, reason: s.reason, failures: s.failures, retryInMs: Math.max(0, (s.until || 0) - now) }));
}

export const resetBreakers = () => state.clear();
