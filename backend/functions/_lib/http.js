// Small HTTP helpers shared by every function.
export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}

export function error(status, message) {
  return json({ ok: false, error: message }, status);
}

export function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      vary: 'origin',
    };
  }
  return {};
}

/** Best-effort per-isolate sliding window limiter. For hard limits bind a KV/Durable Object (see docs). */
const buckets = new Map();
export function rateLimit(key, limit, windowMs, now = Date.now()) {
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) buckets.clear(); // bound memory
  return true;
}

export function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

export function log(event, fields = {}) {
  // Structured, secret-free logging. Never pass tokens, keys or request bodies here.
  console.log(JSON.stringify({ event, ...fields }));
}
