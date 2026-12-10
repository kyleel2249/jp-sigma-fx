// Shared D1 copy of the newest validated candles and of provider-wide holds, so a cold Worker instance neither spends
// provider quota again nor retries a provider another instance already found exhausted. Every call is best effort:
// a missing table or database leaves the in-memory behaviour unchanged.
const db = (env) => (typeof env?.LEDGER_DB?.prepare === 'function' ? env.LEDGER_DB : null);

export async function loadCandles(env, pair, interval) {
  try {
    const row = await db(env)?.prepare('SELECT provider, fetched_at, size, candles_json FROM fx_candle_cache WHERE pair = ?1 AND timeframe = ?2').bind(pair, interval).first();
    if (!row?.candles_json) return null;
    const candles = JSON.parse(row.candles_json);
    if (!Array.isArray(candles) || candles.length === 0) return null;
    return { provider: String(row.provider), at: Number(row.fetched_at), size: Number(row.size), candles };
  } catch { return null; }
}

export async function saveCandles(env, pair, interval, { provider, at, size, candles }) {
  try {
    await db(env)?.prepare(`INSERT INTO fx_candle_cache (pair, timeframe, provider, fetched_at, size, candles_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT(pair, timeframe) DO UPDATE SET provider = excluded.provider, fetched_at = excluded.fetched_at, size = excluded.size, candles_json = excluded.candles_json
      WHERE excluded.size >= fx_candle_cache.size OR excluded.fetched_at - fx_candle_cache.fetched_at > 900000`)
      .bind(pair, interval, provider, at, size, JSON.stringify(candles)).run();
  } catch { /* cache only */ }
}

export async function loadHolds(env, now) {
  try {
    const result = await db(env)?.prepare('SELECT provider, reason, until_ms FROM fx_provider_holds WHERE until_ms > ?1').bind(now).all();
    return (result?.results || []).map((r) => ({ provider: String(r.provider), reason: String(r.reason), until: Number(r.until_ms) }));
  } catch { return []; }
}

export async function saveHold(env, provider, reason, until) {
  try {
    await db(env)?.prepare(`INSERT INTO fx_provider_holds (provider, reason, until_ms) VALUES (?1, ?2, ?3)
      ON CONFLICT(provider) DO UPDATE SET reason = excluded.reason, until_ms = excluded.until_ms`).bind(provider, reason, until).run();
  } catch { /* the in-memory hold still applies */ }
}
