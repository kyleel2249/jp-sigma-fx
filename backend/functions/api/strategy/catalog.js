import { clientKey, rateLimit } from '../../_lib/http.js';
import { FAMILIES, STATUSES, catalogSummary, filterCatalog } from '../../_lib/forex-strategy-catalog.js';

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', ...extra },
});

/**
 * GET /api/strategy/catalog?family=&status=&q=
 * Read-only reference data (no secrets, no trading authority), so it needs no sign-in. Throttled per client.
 */
export async function onRequestGet({ request }) {
  if (!rateLimit(`catalog:${clientKey(request)}`, 30, 60_000)) return json({ ok: false, error: 'rate_limited' }, 429, { 'cache-control': 'no-store' });
  const params = new URL(request.url).searchParams;
  const family = params.get('family') || undefined;
  const status = params.get('status') || undefined;
  if ((family && !FAMILIES[family]) || (status && !STATUSES[status])) {
    return json({ ok: false, error: 'unknown_filter', families: Object.keys(FAMILIES), statuses: Object.keys(STATUSES) }, 400, { 'cache-control': 'no-store' });
  }
  const strategies = filterCatalog({ family, status, q: params.get('q') });
  return json({ ok: true, summary: catalogSummary(), families: FAMILIES, statuses: STATUSES, count: strategies.length, strategies },
    200, { 'cache-control': 'public, max-age=300' });
}
