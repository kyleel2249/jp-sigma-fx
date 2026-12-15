// D1 row-read guard. Cloudflare D1's free tier stops every query once the account passes its daily row-read limit
// (error code 7500), and that also blocks the deploy's own migration step. This module sits between the handlers and
// env.LEDGER_DB and protects the account-wide daily row allowance:
//   1. METER   rows_read / rows_written / calls per table, from D1 statement metadata.
//   2. CACHE   a short read-through cache for the two tiny cache tables, cleared whenever those tables are written.
//   3. SHED    research/analytics reads once the conservative daily budget reaches its configured threshold; writes
//              and essential order-governance reads keep their share while D1 itself is still available.
//   4. FAIL FAST  after Cloudflare reports quota error 7500, all further D1 reads return a clear 503 until 00:00 UTC.
// Usage detail is kept in d1_usage_daily; a single daily aggregate in d1_usage_totals makes cross-isolate refreshes
// a one-row read. The estimate is conservative, not an exact account-wide meter.

const DAY_MS = 86_400_000;
const SYNC_MS = 5 * 60_000;
const RELOAD_MS = 5 * 60_000;
const CACHE_MAX = 200;

export const CACHE_TABLES = new Set(['fx_candle_cache', 'fx_provider_holds']);
export const RESEARCH_TABLES = new Set([
  'fx_candle_observations', 'economic_release_vintages', 'fx_pair_provider_stats',
  'market_data_provider_stats', 'fx_history_backfill_state', 'fx_daily', 'fx_analysis_snapshot',
  'market_data_schedule', 'strategy_idea_audit',
]);
const SHEDDABLE = new Set([...CACHE_TABLES, ...RESEARCH_TABLES]);

export class D1BudgetError extends Error {
  constructor(table, retryAt, reason) {
    super('d1_read_budget_exhausted');
    this.name = 'D1BudgetError';
    this.code = 'd1_read_budget';
    this.table = table;
    this.retryAt = retryAt;
    this.reason = reason;
  }
}

/** True for the error D1 raises when the free tier's daily row-read (or write) allowance is spent. */
export function isD1LimitError(error) {
  const text = `${error?.message || ''} ${error?.cause?.message || ''} ${error?.code || ''}`;
  return /exceeded D1's free tier daily row (read|write) limit|\b7500\b/i.test(text);
}

/** A 503 saying when to retry, when [error] is a spent D1 allowance; null for any other error. No query text is exposed. */
export function d1LimitResponse(error, now = Date.now(), headers = {}) {
  if (!(error instanceof D1BudgetError) && !isD1LimitError(error)) return null;
  const retryAt = Number(error.retryAt) || nextResetMs(now);
  return new Response(JSON.stringify({ ok: false, error: 'd1_daily_limit', retryAt: new Date(retryAt).toISOString() }), {
    status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const nextResetMs = (ms) => (Math.floor(ms / DAY_MS) + 1) * DAY_MS;

const num = (value, fallback) => {
  const raw = String(value ?? '').trim();
  const n = raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function guardConfig(env) {
  // Keep a wide margin below the 5M free-tier ceiling for isolate sync, deployments and unrelated databases.
  const budget = num(env?.D1_DAILY_READ_BUDGET, 2_000_000);
  // The Free plan allows 100k rows written/day. Keep a separate conservative budget.
  const writeBudget = num(env?.D1_DAILY_WRITE_BUDGET, 70_000);
  return {
    budget,
    writeBudget,
    shedPct: Math.min(100, Math.max(1, num(env?.D1_SHED_START_PCT, 70))),
    cacheMs: num(env?.D1_READ_CACHE_MS, 15_000),
    enabled: String(env?.D1_GUARD ?? 'true').trim().toLowerCase() !== 'false',
  };
}

/** Table names a statement reads from or writes to, lower-cased. */
export function tablesOf(sql) {
  const names = new Set();
  for (const m of String(sql).matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/gi)) names.add(m[1].toLowerCase());
  if (/^\s*WITH\b/i.test(sql)) { // a CTE name is not a table
    for (const m of String(sql).matchAll(/(?:\bWITH(?:\s+RECURSIVE)?|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\([^)]*\))?\s+AS\s*\(/gi)) names.delete(m[1].toLowerCase());
  }
  return [...names];
}

export const isReadSql = (sql) => /^\s*(?:SELECT|WITH)\b/i.test(String(sql));
const isWriteSql = (sql) => !isReadSql(sql);

const emptyUsage = () => ({ reads: 0, writes: 0, calls: 0, shed: 0 });

// ---- per-isolate state ------------------------------------------------------------------------------------------
const state = {
  day: null,
  local: new Map(), // table -> usage today in this isolate
  pending: new Map(), // table -> usage not yet written to d1_usage_daily
  persistedReads: 0, // today's aggregate reads from d1_usage_totals (includes what this isolate already flushed)
  persistedWrites: 0, // today's aggregate writes from d1_usage_totals
  lastLoad: 0,
  lastSync: 0,
  persistBlockedUntil: 0,
  exhaustedUntil: 0,
  exhaustedAt: 0,
  syncing: null,
  cache: new Map(),
  cacheHits: 0,
  cacheMisses: 0,
};

export function resetD1Guard() {
  state.day = null; state.local.clear(); state.pending.clear(); state.persistedReads = 0; state.persistedWrites = 0; state.lastLoad = 0;
  state.lastSync = 0; state.persistBlockedUntil = 0; state.exhaustedUntil = 0; state.exhaustedAt = 0; state.syncing = null;
  state.cache.clear(); state.cacheHits = 0; state.cacheMisses = 0;
}

function rollDay(now) {
  const day = dayOf(now);
  if (state.day === day) return;
  state.day = day; state.local.clear(); state.pending.clear(); state.persistedReads = 0; state.persistedWrites = 0; state.lastLoad = 0;
  state.exhaustedUntil = state.exhaustedUntil > now ? state.exhaustedUntil : 0;
}

const bucket = (map, table) => {
  let b = map.get(table);
  if (!b) { b = emptyUsage(); map.set(table, b); }
  return b;
};

function record(table, { reads = 0, writes = 0, calls = 1, shed = 0 }, now) {
  rollDay(now);
  for (const map of [state.local, state.pending]) {
    const b = bucket(map, table);
    b.reads += reads; b.writes += writes; b.calls += calls; b.shed += shed;
  }
}

const sum = (map, key) => { let n = 0; for (const b of map.values()) n += b[key]; return n; };

/** Estimated rows read today across isolates: the daily aggregate plus what this isolate has not flushed yet. */
export function estimatedReadsToday(now = Date.now()) {
  rollDay(now);
  return state.persistedReads + sum(state.pending, 'reads');
}

export function estimatedWritesToday(now = Date.now()) {
  rollDay(now);
  return state.persistedWrites + sum(state.pending, 'writes');
}

export function guardLevel(env, now = Date.now()) {
  const cfg = guardConfig(env);
  if (state.exhaustedUntil > now) return 'exhausted';
  const readPressure = cfg.budget > 0 && estimatedReadsToday(now) >= cfg.budget * (cfg.shedPct / 100);
  const writePressure = cfg.writeBudget > 0 && estimatedWritesToday(now) >= cfg.writeBudget * (cfg.shedPct / 100);
  if (readPressure || writePressure) return 'shedding';
  return 'ok';
}

// ---- cache --------------------------------------------------------------------------------------------------------
const cacheKey = (method, col, sql, binds) => `${method}\u0000${col ?? ''}\u0000${sql}\u0000${JSON.stringify(binds)}`;

function cacheTablesFor(sql) {
  const tables = tablesOf(sql);
  return tables.length > 0 && tables.every((t) => CACHE_TABLES.has(t)) ? tables : null;
}

function cacheGet(key, ttl, now) {
  const hit = state.cache.get(key);
  if (!hit || now - hit.at > ttl) { if (hit) state.cache.delete(key); return undefined; }
  state.cacheHits += 1;
  return structuredClone(hit.value);
}

function cachePut(key, tables, value, now) {
  if (state.cache.size >= CACHE_MAX) state.cache.delete(state.cache.keys().next().value);
  state.cache.set(key, { at: now, tables, value: structuredClone(value) });
  state.cacheMisses += 1;
}

function cacheInvalidate(tables) {
  for (const [key, entry] of state.cache) if (entry.tables.some((t) => tables.includes(t))) state.cache.delete(key);
}

// ---- persistence ---------------------------------------------------------------------------------------------------
async function loadPersisted(raw, now) {
  const day = dayOf(now);
  let row = await raw.prepare('SELECT rows_read, rows_written FROM d1_usage_totals WHERE day = ?1').bind(day).first();
  if (!row) {
    // One-time migration from the older per-table aggregate. Subsequent refreshes read one row, not every table row.
    const legacy = await raw.prepare('SELECT COALESCE(SUM(rows_read), 0) AS reads, COALESCE(SUM(rows_written), 0) AS writes FROM d1_usage_daily WHERE day = ?1').bind(day).first();
    const reads = Math.max(Number(legacy?.reads) || 0, 0);
    const writes = Math.max(Number(legacy?.writes) || 0, 0);
    await raw.prepare('INSERT OR IGNORE INTO d1_usage_totals (day, rows_read, rows_written, updated_at) VALUES (?1, ?2, ?3, ?4)').bind(day, reads, writes, now).run();
    row = await raw.prepare('SELECT rows_read, rows_written FROM d1_usage_totals WHERE day = ?1').bind(day).first();
    state.persistedReads = Math.max(Number(row?.rows_read) || reads, 0);
    state.persistedWrites = Math.max(Number(row?.rows_written) || writes, 0);
  } else {
    state.persistedReads = Math.max(Number(row.rows_read) || 0, 0);
    state.persistedWrites = Math.max(Number(row.rows_written) || 0, 0);
  }
  state.lastLoad = now;
}

async function flushPending(raw, now) {
  const rows = [...state.pending].filter(([, b]) => b.reads || b.writes || b.calls || b.shed);
  if (rows.length === 0) return;
  const day = state.day || dayOf(now);
  const flushedRows = rows.slice(0, 40);
  const statements = flushedRows.map(([table, b]) => raw.prepare(
    `INSERT INTO d1_usage_daily (day, table_name, rows_read, rows_written, calls, shed, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(day, table_name) DO UPDATE SET rows_read = rows_read + excluded.rows_read, rows_written = rows_written + excluded.rows_written,
       calls = calls + excluded.calls, shed = shed + excluded.shed, updated_at = excluded.updated_at`,
  ).bind(day, table, b.reads, b.writes, b.calls, b.shed, now));
  const flushedReads = flushedRows.reduce((total, [, usage]) => total + usage.reads, 0);
  const flushedWrites = flushedRows.reduce((total, [, usage]) => total + usage.writes, 0);
  // One aggregate row keeps cross-isolate read and write budget refreshes cheap.
  statements.push(raw.prepare(
    `INSERT INTO d1_usage_totals (day, rows_read, rows_written, updated_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(day) DO UPDATE SET rows_read = rows_read + excluded.rows_read,
       rows_written = rows_written + excluded.rows_written, updated_at = excluded.updated_at`,
  ).bind(day, flushedReads, flushedWrites, now));
  await raw.batch(statements);
  for (const [table] of flushedRows) state.pending.delete(table);
  state.persistedReads += flushedReads;
  state.persistedWrites += flushedWrites;
}

/** Writes unflushed usage to d1_usage_daily and refreshes the cross-isolate total. At most once per minute; never throws. */
export async function syncD1Usage(env, now = Date.now()) {
  const raw = env?.LEDGER_DB?.__raw;
  if (!raw || state.syncing || now < state.persistBlockedUntil) return;
  rollDay(now);
  const dueFlush = now - state.lastSync >= SYNC_MS && sum(state.pending, 'calls') > 0;
  const dueLoad = now - state.lastLoad >= RELOAD_MS;
  if (!dueFlush && !dueLoad) return;
  if (state.exhaustedUntil > now) return; // D1 refuses everything right now; keep the counts in memory
  state.syncing = (async () => {
    try {
      if (dueLoad) await loadPersisted(raw, now);
      if (dueFlush) { state.lastSync = now; await flushPending(raw, now); }
    } catch (error) {
      if (isD1LimitError(error)) markExhausted(now);
      else state.persistBlockedUntil = now + 300_000; // table missing or D1 unreachable: retry in 5 minutes
    } finally { state.syncing = null; }
  })();
  await state.syncing;
}

function markExhausted(now) {
  if (state.exhaustedUntil > now) return;
  state.exhaustedUntil = nextResetMs(now);
  state.exhaustedAt = now;
  try { console.log(JSON.stringify({ event: 'd1_daily_limit_reached', resetsAt: new Date(state.exhaustedUntil).toISOString() })); } catch { /* logging only */ }
}

// ---- the guarded database -----------------------------------------------------------------------------------------
function gate(env, sql, now) {
  const cfg = guardConfig(env);
  if (!cfg.enabled) return;
  const level = guardLevel(env, now);
  const tables = tablesOf(sql);

  // Once Cloudflare rejects either allowance, fail fast for every operation. Required order/risk writes
  // must fail closed rather than repeatedly calling a database that has already stopped accepting writes.
  if (level === 'exhausted') {
    const table = tables[0] || 'unknown';
    record(table, { calls: 0, shed: 1 }, now);
    throw new D1BudgetError(table, state.exhaustedUntil || nextResetMs(now), 'exhausted');
  }

  if (isReadSql(sql)) {
    if (level !== 'shedding') return;
    if (tables.length === 0 || !tables.every((t) => SHEDDABLE.has(t))) return;
    if (!tables.some((t) => RESEARCH_TABLES.has(t))) return;
    const table = tables.find((t) => RESEARCH_TABLES.has(t)) || tables[0];
    record(table, { calls: 0, shed: 1 }, now);
    throw new D1BudgetError(table, nextResetMs(now), 'shedding');
  }

  // Shed only non-critical research persistence near the write budget. Orders, positions, risk
  // approvals and the execution ledger remain writable until Cloudflare's actual limit is reached.
  const writeThreshold = cfg.writeBudget * (cfg.shedPct / 100);
  if (cfg.writeBudget > 0 && estimatedWritesToday(now) >= writeThreshold &&
      tables.length > 0 && tables.every((t) => RESEARCH_TABLES.has(t))) {
    const table = tables[0];
    record(table, { calls: 0, shed: 1 }, now);
    throw new D1BudgetError(table, nextResetMs(now), 'write_shedding');
  }
}

function meterResult(sql, result, now) {
  try {
    const meta = result?.meta || {};
    const tables = tablesOf(sql);
    const reads = Number(meta.rows_read) || 0;
    const writes = Number(meta.rows_written) || 0;
    const primary = tables[0] || 'unknown';
    record(primary, { reads, writes }, now);
  } catch { /* metering must never break a query */ }
}

function failed(error, now) {
  if (isD1LimitError(error)) markExhausted(now);
  throw error;
}

function wrapStatement(env, raw, sql, binds, clock) {
  const run = async (method, col) => {
    const now = clock();
    gate(env, sql, now);
    const tables = cacheTablesFor(sql);
    const cfg = guardConfig(env);
    const cacheable = tables && isReadSql(sql) && cfg.cacheMs > 0 && (method === 'first' || method === 'all');
    const key = cacheable ? cacheKey(method, col, sql, binds) : null;
    if (key) {
      const hit = cacheGet(key, cfg.cacheMs, now);
      if (hit !== undefined) { record(tables[0], { calls: 0 }, now); return hit; }
    }
    try {
      if (method === 'first') {
        // first() returns no meta, so read through all() to learn how many rows were scanned.
        if (typeof raw.all === 'function') {
          const res = await raw.all();
          meterResult(sql, res, now);
          const row = res?.results?.[0] ?? null;
          let value = row;
          if (col !== undefined && col !== null) {
            if (row && !(col in row)) throw new Error(`D1_ERROR: Column not found: ${col}`);
            value = row ? row[col] : null;
          }
          if (key) cachePut(key, tables, value, now);
          return value;
        }
        return await (col === undefined ? raw.first() : raw.first(col));
      }
      const res = await raw[method]();
      meterResult(sql, res, now);
      if (isWriteSql(sql)) cacheInvalidate(tablesOf(sql));
      if (key) cachePut(key, tables, res, now);
      return res;
    } catch (error) {
      if (error instanceof D1BudgetError) throw error;
      return failed(error, now);
    }
  };
  return {
    __raw: raw,
    __sql: sql,
    bind: (...args) => wrapStatement(env, raw.bind(...args), sql, args, clock),
    first: (col) => run('first', col),
    all: () => run('all'),
    run: () => run('run'),
    raw: (...args) => raw.raw(...args),
  };
}

/**
 * Wraps env.LEDGER_DB once per binding. The wrapper keeps every D1 method (unknown ones pass straight through) and
 * exposes `__raw` for the guard's own bookkeeping queries, which are not counted against the budget.
 */
export function guardDatabase(env, { now = Date.now } = {}) {
  const raw = env?.LEDGER_DB;
  if (!raw || typeof raw.prepare !== 'function' || raw.__d1guard) return env;
  if (!guardConfig(env).enabled) return env;
  const clock = () => now();
  const guarded = new Proxy(raw, {
    get(target, prop) {
      if (prop === '__d1guard') return true;
      if (prop === '__raw') return target;
      if (prop === 'prepare') return (sql) => wrapStatement(env, target.prepare(sql), sql, [], clock);
      if (prop === 'batch') {
        return async (statements) => {
          const at = clock();
          try {
            const results = await target.batch(statements.map((s) => s?.__raw || s));
            statements.forEach((s, i) => {
              if (!s?.__raw) return;
              if (results?.[i]) meterResult(s.__sql || '', results[i], at);
              if (isWriteSql(s.__sql || '')) cacheInvalidate(tablesOf(s.__sql));
            });
            return results;
          } catch (error) { return failed(error, at); }
        };
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  env.LEDGER_DB = guarded;
  return env;
}

/** Usage figures for the /api/d1-usage route and the health readout. */
export function d1UsageSnapshot(env, now = Date.now()) {
  rollDay(now);
  const cfg = guardConfig(env);
  const tables = [...state.local].map(([table, b]) => ({ table, ...b, class: CACHE_TABLES.has(table) ? 'cache' : RESEARCH_TABLES.has(table) ? 'research' : 'essential' }))
    .sort((a, b) => (b.reads + b.writes) - (a.reads + a.writes));
  const reads = estimatedReadsToday(now);
  return {
    guard: cfg.enabled ? 'on' : 'off',
    level: guardLevel(env, now),
    day: state.day,
    estimatedReadsToday: reads,
    dailyBudget: cfg.budget,
    shedStartsAt: Math.round(cfg.budget * (cfg.shedPct / 100)),
    budgetUsedPct: cfg.budget > 0 ? Math.round((reads / cfg.budget) * 1000) / 10 : null,
    estimatedWritesToday: estimatedWritesToday(now),
    dailyWriteBudget: cfg.writeBudget,
    shedStartsAtWrite: Math.round(cfg.writeBudget * (cfg.shedPct / 100)),
    writeBudgetUsedPct: cfg.writeBudget > 0 ? Math.round((estimatedWritesToday(now) / cfg.writeBudget) * 1000) / 10 : null,
    freeTierReadLimit: 5_000_000,
    freeTierWriteLimit: 100_000,
    exhaustedUntil: state.exhaustedUntil > now ? new Date(state.exhaustedUntil).toISOString() : null,
    nextResetUtc: new Date(nextResetMs(now)).toISOString(),
    thisIsolate: { reads: sum(state.local, 'reads'), writes: sum(state.local, 'writes'), calls: sum(state.local, 'calls'), shed: sum(state.local, 'shed') },
    cache: { entries: state.cache.size, hits: state.cacheHits, misses: state.cacheMisses, ttlMs: cfg.cacheMs },
    tables,
    note: 'Estimate: per-isolate read/write counts merged through d1_usage_totals; per-table detail is retained in d1_usage_daily. D1 itself is the authority on the real account-wide limits.',
  };
}

/** Last `days` days of persisted usage, newest first, for trend charts. Costs at most a few dozen row reads. */
export async function d1UsageHistory(env, days = 7, now = Date.now()) {
  const raw = env?.LEDGER_DB?.__raw || env?.LEDGER_DB;
  if (!raw?.prepare) return [];
  const from = dayOf(now - (Math.max(1, Math.min(30, days)) - 1) * DAY_MS);
  try {
    const { results = [] } = await raw.prepare(
      `SELECT day, SUM(rows_read) AS rows_read, SUM(rows_written) AS rows_written, SUM(calls) AS calls, SUM(shed) AS shed
         FROM d1_usage_daily WHERE day >= ?1 GROUP BY day ORDER BY day DESC`,
    ).bind(from).all();
    return results.map((r) => ({ day: String(r.day), rowsRead: Number(r.rows_read), rowsWritten: Number(r.rows_written), calls: Number(r.calls), shed: Number(r.shed) }));
  } catch { return []; }
}
