// Macro and news providers for Oracle and Meridian: FRED (rates, real yield, breakeven, dollar, VIX) and NewsAPI headlines.
// Keys stay server-side. A provider without a key reports not_configured and never invents data.
const timeoutMs = 9000;
const DAY = 86_400_000;
const call = (...args) => globalThis.fetch(...args);

async function getJson(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await call(url, { ...init, signal: controller.signal, headers: { accept: 'application/json', ...(init.headers || {}) } });
    if (!response.ok) throw new Error('provider_http_' + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}

const cache = new Map();
export function resetMacroNewsCache() { cache.clear(); }
const fresh = (key, ttl) => { const hit = cache.get(key); return hit && Date.now() - hit.at < ttl ? hit.value : null; };
const remember = (key, value) => { if (cache.size >= 20) cache.delete(cache.keys().next().value); cache.set(key, { at: Date.now(), value }); };

// Levels (yields, breakeven) carry the one-step change; index series also carry a percent change.
const FRED_SERIES = [
  { id: 'DGS10', symbol: 'US_10Y', kind: 'level' },
  { id: 'DFII10', symbol: 'US_10Y_REAL', kind: 'level' },
  { id: 'T10YIE', symbol: 'US_10Y_BREAKEVEN', kind: 'level' },
  { id: 'DTWEXBGS', symbol: 'USD_BROAD_INDEX', kind: 'index' },
  { id: 'VIXCLS', symbol: 'VIX', kind: 'index' },
];

export async function fetchFredMacro(env) {
  if (!env?.FRED_API_KEY) return { status: 'not_configured', rows: [], source: 'fred' };
  const hit = fresh('fred', 3 * 3_600_000);
  if (hit) return { ...hit, cached: true };
  const rows = await Promise.all(FRED_SERIES.map(async (series) => {
    try {
      const payload = await getJson('https://api.stlouisfed.org/fred/series/observations?' + new URLSearchParams({
        series_id: series.id, api_key: env.FRED_API_KEY, file_type: 'json', sort_order: 'desc', limit: '5',
      }));
      const observations = (payload?.observations || []).filter((o) => o && o.value !== '.' && Number.isFinite(Number(o.value)));
      const latest = observations[0];
      if (!latest) return { symbol: series.symbol, series: series.id, source: 'fred', status: 'unavailable' };
      const previous = observations[1] ? Number(observations[1].value) : null;
      const value = Number(latest.value);
      const ageDays = (Date.now() - Date.parse(latest.date + 'T00:00:00Z')) / DAY;
      const row = {
        symbol: series.symbol, series: series.id, value, previous,
        change: previous === null ? null : value - previous,
        timestamp: latest.date, source: 'fred', status: ageDays <= 7 ? 'ok' : 'stale',
      };
      if (series.kind === 'index' && previous > 0) row.changePercent = (value / previous - 1) * 100;
      return row;
    } catch (error) {
      return { symbol: series.symbol, series: series.id, source: 'fred', status: 'error', error: String(error?.message || error) };
    }
  }));
  const value = { status: rows.some((r) => r.status === 'ok') ? 'ok' : 'error', rows, source: 'fred', fetchedAt: new Date().toISOString() };
  if (value.status === 'ok') remember('fred', value);
  return { ...value, cached: false };
}

const NEWS_QUERY = 'forex OR "Federal Reserve" OR "European Central Bank" OR "Bank of England" OR "Bank of Japan" OR "Treasury yields"';

export async function fetchNewsApi(env, now = new Date()) {
  if (!env?.NEWS_API_KEY) return { status: 'not_configured', items: [], source: 'newsapi' };
  const hit = fresh('newsapi', 20 * 60_000);
  if (hit) return { ...hit, cached: true };
  try {
    const payload = await getJson('https://newsapi.org/v2/everything?' + new URLSearchParams({
      q: NEWS_QUERY, from: new Date(now.getTime() - 2 * DAY).toISOString(), language: 'en', sortBy: 'publishedAt', pageSize: '30',
    }), { headers: { 'x-api-key': env.NEWS_API_KEY } });
    if (payload?.status && payload.status !== 'ok') throw new Error(String(payload.code || payload.message || 'newsapi_error').slice(0, 80));
    const items = (Array.isArray(payload?.articles) ? payload.articles : [])
      .filter((a) => a && a.title && a.title !== '[Removed]')
      .map((a) => ({
        id: 'news:' + String(a.url || a.title), title: String(a.title).trim(), url: a.url || null,
        publisher: a.source?.name || null,
        publishedAt: Number.isFinite(Date.parse(a.publishedAt)) ? new Date(a.publishedAt).toISOString() : null,
        source: 'newsapi', impact: 'unrated',
      }));
    const value = { status: 'ok', items, source: 'newsapi', fetchedAt: new Date().toISOString() };
    remember('newsapi', value);
    return { ...value, cached: false };
  } catch (error) {
    return { status: 'error', items: [], source: 'newsapi', error: String(error?.message || error) };
  }
}
