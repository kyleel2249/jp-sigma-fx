import { FX_PAIRS, FX_INTERVALS } from './fx-feed.js';
import { INTERVAL_MS } from './feed-validation.js';

const db = (env) => env?.LEDGER_DB?.prepare ? env.LEDGER_DB : null;
const asNum = (v) => Number.isFinite(Number(v)) ? Number(v) : null;
const safeJson = (v) => { try { return JSON.stringify(v ?? {}); } catch { return '{}'; } };
export const normaliseFxPairCode = (pair) => String(pair||'').trim().toUpperCase().replace(/\.[A-Z0-9]{1,6}$/,'');
export const isFxPairCode = (pair) => normaliseFxPairCode(pair).replace(/USDT$/, '') === 'GBPUSD';

export function marketDataPriority(now = new Date()) {
  const hour = (zone) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(now);
  const london = weekday !== 'Sat' && weekday !== 'Sun' && hour('Europe/London') >= 8 && hour('Europe/London') < 17;
  const newYork = weekday !== 'Sat' && weekday !== 'Sun' && hour('America/New_York') >= 8 && hour('America/New_York') < 17;
  const overlap = london && newYork;
  return {
    london, newYork, overlap,
    marketOpen: true,
    marketDataTier: overlap ? 'critical' : (london || newYork) ? 'high' : 'normal',
    recommendedRefreshSeconds: overlap ? 15 : (london || newYork) ? 30 : 300,
    economicRefreshSeconds: 900,
    rationale: overlap ? 'London-New York overlap: prioritise tradable candle and quote refresh.' :
      (london || newYork) ? 'Active major FX session: prioritise market data.' :
      'Outside major sessions: reduce market polling and retain release-calendar cadence.',
  };
}

export function economicRefreshDue({ now = Date.now(), lastFetchAt = 0, nextReleaseAt = null } = {}) {
  const beforeRelease = Number.isFinite(Number(nextReleaseAt)) && Number(nextReleaseAt) >= now - 30 * 60_000 && Number(nextReleaseAt) <= now + 30 * 60_000;
  const interval = beforeRelease ? 60_000 : 15 * 60_000;
  return { due: now - Number(lastFetchAt || 0) >= interval, intervalMs: interval, priority: beforeRelease ? 'release_window' : 'scheduled' };
}

export async function recordProviderFailure(env, provider, pair, timeframe, failedAt = Date.now()) {
  const database=db(env); if(!database || !provider || !isFxPairCode(pair) || !FX_INTERVALS[timeframe]) return false;
  await database.prepare(`INSERT INTO market_data_provider_stats(provider,observations,failures,last_failure_at,updated_at)
    VALUES(?1,0,1,?2,?2) ON CONFLICT(provider) DO UPDATE SET failures=failures+1,
    last_failure_at=excluded.last_failure_at,updated_at=excluded.updated_at`).bind(provider,Number(failedAt)).run();
  await database.prepare(`INSERT INTO fx_pair_provider_stats(pair,timeframe,provider,successes,failures,last_failure_at,updated_at)
    VALUES(?1,?2,?3,0,1,?4,?4) ON CONFLICT(pair,timeframe,provider) DO UPDATE SET failures=failures+1,
    last_failure_at=excluded.last_failure_at,updated_at=excluded.updated_at`).bind(pair,timeframe,provider,Number(failedAt)).run();
  return true;
}

export async function compareSpotProviderCandles(env, pair, timeframe, provider, candles, maxBps = 25) {
  const database=db(env);
  if(!database || provider==='bitget_cfd' || !Array.isArray(candles) || !candles.length) return {ok:true,compared:0,maxDifferenceBps:0};
  const sample=candles.slice(-20);
  const start=Number(sample[0].t),end=Number(sample.at(-1).t);
  const {results=[]}=await database.prepare(`SELECT a.candle_at,a.provider,a.close FROM fx_candle_observations a
    WHERE a.pair=?1 AND a.timeframe=?2 AND a.provider<>?3 AND a.provider<>'bitget_cfd'
    AND a.candle_at>=?4 AND a.candle_at<=?5`).bind(pair,timeframe,provider,start,end).all();
  const byTime=new Map(results.map(r=>[Number(r.candle_at),{provider:r.provider,close:Number(r.close)}]));
  const diffs=[];
  for(const candle of sample) {
    const other=byTime.get(Number(candle.t));
    if(!other || !(other.close>0)) continue;
    const bps=Math.abs(Number(candle.c)-other.close)/((Number(candle.c)+other.close)/2)*10000;
    diffs.push({provider:other.provider,time:Number(candle.t),differenceBps:bps});
  }
  const maximum=diffs.reduce((n,x)=>Math.max(n,x.differenceBps),0);
  return {ok:maximum<=maxBps,compared:diffs.length,maxDifferenceBps:Number(maximum.toFixed(4)),limitBps:maxBps,observations:diffs};
}

export function assessHistoricalCandidate(candles, timeframe) {
  const intervalMs=INTERVAL_MS[timeframe];
  if(!intervalMs || !Array.isArray(candles) || !candles.length) return {ok:false,reason:'empty_or_unsupported_candidate',warnings:[]};
  let previous=-Infinity;
  const warnings=[];
  for(let i=0;i<candles.length;i++) {
    const c=candles[i], values=[c?.t,c?.o,c?.h,c?.l,c?.c,c?.v??0].map(Number);
    if(!values.every(Number.isFinite)) return {ok:false,reason:'non_finite_value',index:i,warnings};
    const [t,o,h,l,close,volume]=values;
    if(t<=0 || o<=0 || h<=0 || l<=0 || close<=0 || volume<0) return {ok:false,reason:'non_positive_or_negative_value',index:i,warnings};
    if(h<Math.max(o,l,close) || l>Math.min(o,h,close)) return {ok:false,reason:'inconsistent_ohlc',index:i,warnings};
    if(t%intervalMs!==0) return {ok:false,reason:'misaligned_timestamp',index:i,warnings};
    if(t<=previous) return {ok:false,reason:'unordered_or_duplicate_timestamp',index:i,warnings};
    if(previous!==-Infinity && t-previous>intervalMs) warnings.push({reason:'missing_interval',from:previous+intervalMs,to:t-intervalMs});
    previous=t;
  }
  return {ok:true,count:candles.length,firstAt:Number(candles[0].t),lastAt:Number(candles.at(-1).t),warnings};
}

export async function persistCandleObservations(env, pair, timeframe, provider, candles, fetchedAt = Date.now()) {
  const database=db(env);
  if(!database || !isFxPairCode(pair) || !FX_INTERVALS[timeframe] || provider!=='bitget_usdt_futures') return 0;
  const verdict=assessHistoricalCandidate(candles,timeframe);
  if(!verdict.ok) return 0;
  const batchId=globalThis.crypto?.randomUUID?.() || `candidate-${Number(fetchedAt)}-${verdict.count}`;
  const rows=candles.map(c=>[normaliseFxPairCode(pair),timeframe,provider,Number(c.t),Number(c.o),Number(c.h),Number(c.l),Number(c.c),Math.max(0,Number(c.v)||0),Number(fetchedAt),batchId]);
  // Persist candidate separately first. If promotion fails, the active observations remain untouched.
  let stagedCount=0;
  for(let i=0;i<rows.length;i+=150) {
    const chunk=rows.slice(i,i+150);
    const staged=await database.prepare(`INSERT OR REPLACE INTO fx_candle_candidate
      (pair,timeframe,provider,candle_at,open,high,low,close,volume,fetched_at,batch_id)
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
        json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
        json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]'),
        json_extract(value,'$[9]'),json_extract(value,'$[10]') FROM json_each(?1) c
      WHERE NOT EXISTS (SELECT 1 FROM fx_candle_observations a WHERE a.pair=json_extract(c.value,'$[0]')
        AND a.timeframe=json_extract(c.value,'$[1]') AND a.provider=json_extract(c.value,'$[2]')
        AND a.candle_at=json_extract(c.value,'$[3]') AND a.open=json_extract(c.value,'$[4]')
        AND a.high=json_extract(c.value,'$[5]') AND a.low=json_extract(c.value,'$[6]')
        AND a.close=json_extract(c.value,'$[7]') AND a.volume=json_extract(c.value,'$[8]'))`)
      .bind(JSON.stringify(chunk)).run();
    stagedCount+=Number(staged?.meta?.changes)||0;
  }
  if(stagedCount>0) {
  const promote=database.prepare(`INSERT INTO fx_candle_observations
    (pair,timeframe,provider,candle_at,open,high,low,close,volume,fetched_at)
    SELECT pair,timeframe,provider,candle_at,open,high,low,close,volume,fetched_at
    FROM fx_candle_candidate WHERE batch_id=?1
    ON CONFLICT(pair,timeframe,provider,candle_at) DO UPDATE SET
      open=excluded.open,high=excluded.high,low=excluded.low,close=excluded.close,volume=excluded.volume,fetched_at=excluded.fetched_at
    WHERE excluded.fetched_at>=fx_candle_observations.fetched_at`).bind(batchId);
  const audit=database.prepare(`INSERT INTO fx_candle_ingestion_audit
    (batch_id,pair,timeframe,provider,fetched_at,candle_count,first_at,last_at,warnings_json,status)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'promoted')`)
    .bind(batchId,normaliseFxPairCode(pair),timeframe,provider,Number(fetchedAt),verdict.count,verdict.firstAt,verdict.lastAt,safeJson(verdict.warnings));
  const cleanup=database.prepare('DELETE FROM fx_candle_candidate WHERE batch_id=?1').bind(batchId);
  // D1 batch is transactional: active history is promoted and candidate rows removed together.
  await database.batch([promote,audit,cleanup]);
  }
  await database.prepare(`INSERT INTO market_data_provider_stats(provider,observations,failures,last_success_at,updated_at)
    VALUES(?1,1,0,?2,?2) ON CONFLICT(provider) DO UPDATE SET observations=observations+1,
    last_success_at=excluded.last_success_at,updated_at=excluded.updated_at`).bind(provider,Number(fetchedAt)).run();
  await database.prepare(`INSERT INTO fx_pair_provider_stats(pair,timeframe,provider,successes,failures,last_success_at,updated_at)
    VALUES(?1,?2,?3,1,0,?4,?4) ON CONFLICT(pair,timeframe,provider) DO UPDATE SET successes=successes+1,
    last_success_at=excluded.last_success_at,updated_at=excluded.updated_at`).bind(normaliseFxPairCode(pair),timeframe,provider,Number(fetchedAt)).run();
  return verdict.count;
}


/** Build complete, UTC-aligned derived candles from validated 1m source bars. Incomplete buckets are omitted. */
export function aggregateMinuteCandles(candles, targetMinutes) {
  const minutes=Number(targetMinutes);
  if(![2,3,5,10].includes(minutes) || !Array.isArray(candles)) return [];
  const step=minutes*60_000, groups=new Map();
  for(const candle of candles) {
    const t=Number(candle?.t),o=Number(candle?.o),h=Number(candle?.h),l=Number(candle?.l),close=Number(candle?.c),v=Number(candle?.v??0);
    if(![t,o,h,l,close,v].every(Number.isFinite) || t<=0 || o<=0 || h<=0 || l<=0 || close<=0 || v<0 ||
      h<Math.max(o,l,close) || l>Math.min(o,h,close) || t%60_000!==0) continue;
    const bucket=Math.floor(t/step)*step;
    const group=groups.get(bucket)||{t:bucket,o,h,l,c:close,v,count:0,last:t};
    if(!groups.has(bucket)) groups.set(bucket,group);
    else {group.h=Math.max(group.h,h);group.l=Math.min(group.l,l);if(t>group.last){group.c=close;group.last=t;}group.v+=v;}
    group.count++;
  }
  return [...groups.values()].filter(g=>g.count===minutes && g.last===g.t+(minutes-1)*60_000)
    .sort((a,b)=>a.t-b.t).map(({last,count,...bar})=>bar);
}

/** Record nightly pipeline quality for observability only. It is deliberately not read by trading/execution paths. */
export async function recordFxPipelineCycle(env,{pair='GBPUSD',provider='bitget_usdt_futures',at=Date.now(),ok,error=null}={}) {
  const database=db(env); if(!database) return null;
  const day=new Date(Number(at)).toISOString().slice(0,10);
  const key=normaliseFxPairCode(pair);
  const current=await database.prepare('SELECT last_cycle_date,consecutive_clean_cycles,total_clean_cycles,total_failed_cycles FROM fx_data_pipeline_qualification WHERE pair=?1 AND provider=?2').bind(key,provider).first();
  const sameDay=current?.last_cycle_date===day;
  const priorDay=current?.last_cycle_date===new Date(Number(at)-86400000).toISOString().slice(0,10);
  let streak=Number(current?.consecutive_clean_cycles)||0,clean=Number(current?.total_clean_cycles)||0,failed=Number(current?.total_failed_cycles)||0;
  if(ok) {
    if(!sameDay) streak=priorDay?streak+1:1;
    clean+=sameDay?0:1;
  } else { streak=0;failed+=sameDay?0:1; }
  const qualifiedAt=streak>=5?Number(at):null;
  await database.prepare(`INSERT INTO fx_data_pipeline_qualification
    (pair,provider,last_cycle_date,consecutive_clean_cycles,total_clean_cycles,total_failed_cycles,last_status,last_error,last_run_at,qualified_at,updated_at)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?9)
    ON CONFLICT(pair,provider) DO UPDATE SET last_cycle_date=excluded.last_cycle_date,
    consecutive_clean_cycles=excluded.consecutive_clean_cycles,total_clean_cycles=excluded.total_clean_cycles,
    total_failed_cycles=excluded.total_failed_cycles,last_status=excluded.last_status,last_error=excluded.last_error,
    last_run_at=excluded.last_run_at,qualified_at=COALESCE(excluded.qualified_at,fx_data_pipeline_qualification.qualified_at),
    updated_at=excluded.updated_at`)
    .bind(key,provider,day,streak,clean,failed,ok?'clean':'failed',error?String(error).slice(0,240):null,Number(at),qualifiedAt).run();
  return {pair:key,provider,lastCycleDate:day,consecutiveCleanCycles:streak,totalCleanCycles:clean,totalFailedCycles:failed,
    lastStatus:ok?'clean':'failed',qualified:streak>=5,qualifiedAt:qualifiedAt||null,executionLock:false};
}

export async function persistEconomicReleaseVintages(env, events, observedAt = Date.now()) {
  const database=db(env);
  if(!database || !Array.isArray(events)) return 0;
  const rows=[];
  for(const event of events) {
    const releaseAt=Date.parse(event.time || event.releaseAt || '');
    if(!Number.isFinite(releaseAt) || !event.title) continue;
    const source=String(event.source || 'unknown').slice(0,80);
    const title=String(event.title).trim().toLowerCase().replace(/\s+/g,' ').slice(0,240);
    const eventKey=`${source}:${title}:${releaseAt}`;
    const eventObservedAt=event.observedAt==null?Number(observedAt):(Number.isFinite(Number(event.observedAt))?Number(event.observedAt):Date.parse(event.observedAt));
    const seenAt=Number.isFinite(eventObservedAt)?eventObservedAt:Number(observedAt);
    rows.push([eventKey,source,String(event.title).slice(0,240),String(event.currency||'').slice(0,8),
      Math.max(0,Math.min(3,Number(event.importance)||0)),releaseAt,seenAt,
      event.actual==null?null:String(event.actual),event.forecast==null?null:String(event.forecast),
      event.previous==null?null:String(event.previous),safeJson(event)]);
  }
  for(let i=0;i<rows.length;i+=200) {
    await database.prepare(`INSERT OR IGNORE INTO economic_release_vintages
      (event_key,source,event_title,currency,importance,release_at,observed_at,actual,forecast,previous,raw_json)
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
        json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
        json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]'),
        json_extract(value,'$[9]'),json_extract(value,'$[10]') FROM json_each(?1)`).bind(JSON.stringify(rows.slice(i,i+200))).run();
  }
  return rows.length;
}

export async function economicReleaseHistory(env, { from = 0, to = Date.now()+86400000, asOf = Date.now(), currency = null, limit = 500 } = {}) {
  const database=db(env); if(!database) throw new Error('history_database_unavailable');
  const filters=['release_at>=?1','release_at<=?2','observed_at<=?3'];
  const params=[Number(from),Number(to),Number(asOf)];
  if(currency){filters.push('currency=?'+(params.length+1));params.push(currency.toUpperCase());}
  params.push(Math.min(2000,Math.max(1,Number(limit)||500)));
  const {results=[]}=await database.prepare(`SELECT event_key,source,event_title,currency,importance,release_at,
    MIN(observed_at) AS first_observed_at,MAX(observed_at) AS last_observed_at,
    (SELECT actual FROM economic_release_vintages v2 WHERE v2.event_key=v.event_key AND v2.observed_at<=?3 AND v2.actual IS NOT NULL ORDER BY v2.observed_at ASC LIMIT 1) AS original_actual,
    (SELECT actual FROM economic_release_vintages v3 WHERE v3.event_key=v.event_key AND v3.observed_at<=?3 AND v3.actual IS NOT NULL ORDER BY v3.observed_at DESC LIMIT 1) AS asof_actual,
    (SELECT forecast FROM economic_release_vintages v4 WHERE v4.event_key=v.event_key AND v4.observed_at<=?3 ORDER BY v4.observed_at ASC LIMIT 1) AS original_forecast,
    (SELECT previous FROM economic_release_vintages v5 WHERE v5.event_key=v.event_key AND v5.observed_at<=?3 ORDER BY v5.observed_at ASC LIMIT 1) AS original_previous,
    (SELECT forecast FROM economic_release_vintages v6 WHERE v6.event_key=v.event_key AND v6.observed_at<=?3 ORDER BY v6.observed_at DESC LIMIT 1) AS asof_forecast,
    (SELECT previous FROM economic_release_vintages v7 WHERE v7.event_key=v.event_key AND v7.observed_at<=?3 ORDER BY v7.observed_at DESC LIMIT 1) AS asof_previous,
    COUNT(*) AS vintages FROM economic_release_vintages v WHERE ${filters.join(' AND ')}
    GROUP BY event_key ORDER BY release_at DESC LIMIT ?${params.length}`).bind(...params).all();
  return results.map(r=>({...r,release_at:Number(r.release_at),first_observed_at:Number(r.first_observed_at),last_observed_at:Number(r.last_observed_at),vintages:Number(r.vintages)}));
}

// A completeness report scans every stored candle of a pair several times, so it is saved and reused (default 6 h,
// D1_HEALTH_CACHE_MS, "0" disables). Freshness stays live: the newest candle costs about one indexed row read.
export async function cachedCompletenessReport(env, pair, timeframe, now = Date.now(), { fresh = false } = {}) {
  pair=normaliseFxPairCode(pair);
  const database=db(env);
  const raw=String(env?.D1_HEALTH_CACHE_MS??'').trim(), ttl=raw!==''&&Number(raw)>=0?Number(raw):6*3600000;
  if(!database || !ttl || !isFxPairCode(pair) || !FX_INTERVALS[timeframe]) return dataCompletenessReport(env,pair,timeframe,now);
  const kind='health_'+timeframe;
  if(!fresh) {
    try {
      const row=await database.prepare('SELECT generated_at, report_json FROM fx_analysis_snapshot WHERE pair = ?1 AND kind = ?2').bind(pair,kind).first();
      const age=now-Number(row?.generated_at);
      if(row && age>=0 && age<ttl) {
        const report=JSON.parse(row.report_json);
        const newest=await database.prepare('SELECT MAX(candle_at) AS last_at FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2').bind(pair,timeframe).first();
        const latest=Number(newest?.last_at)||0, marketOpen=true;
        const stale=!latest||(marketOpen&&now-latest>INTERVAL_MS[timeframe]*2+60_000);
        return {...report,cachedAt:Number(row.generated_at),coverage:{...report.coverage,lastAt:latest||null},
          freshness:{marketOpen,ageSeconds:latest?Math.max(0,Math.round((now-latest)/1000)):null,stale},
          status:!latest?'no_history':(marketOpen&&stale)?'stale':'available'};
      }
    } catch { /* no usable snapshot: compute it */ }
  }
  const report=await dataCompletenessReport(env,pair,timeframe,now);
  if(report.status!=='no_history') {
    try {
      await database.prepare(`INSERT INTO fx_analysis_snapshot (pair, kind, generated_at, rows, first_date, last_date, report_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT(pair, kind) DO UPDATE SET generated_at=excluded.generated_at, rows=excluded.rows, first_date=excluded.first_date, last_date=excluded.last_date, report_json=excluded.report_json`)
        .bind(pair,kind,now,report.coverage.candles,new Date(report.coverage.firstAt).toISOString().slice(0,10),new Date(report.coverage.lastAt).toISOString().slice(0,10),JSON.stringify(report)).run();
    } catch { /* caching is optional */ }
  }
  return report;
}

/** Bars analysed for gaps, counts and provider agreement. Scanning all stored history exhausts D1's daily row reads. */
export const HEALTH_WINDOW_BARS = 1000;

export async function dataCompletenessReport(env, pair, timeframe, now = Date.now(), { full = false } = {}) {
  pair=normaliseFxPairCode(pair);
  const database=db(env); if(!database) throw new Error('history_database_unavailable');
  if(!isFxPairCode(pair) || !FX_INTERVALS[timeframe]) throw new Error('unsupported_pair_or_timeframe');
  // Calendar time for the window, widened by half again so weekends do not shrink it below the bar count.
  const windowFrom=full?0:Math.max(0,Math.floor(now-HEALTH_WINDOW_BARS*INTERVAL_MS[timeframe]*1.5));
  const {results=[]}=await database.prepare(`SELECT s.provider,COALESCE(s.failures,0) AS failures,COALESCE(s.successes,0) AS successes,
    h.oldest_at AS history_oldest_at,COALESCE(h.complete,0) AS history_complete
    FROM fx_pair_provider_stats s
    LEFT JOIN fx_history_backfill_state h ON h.pair=s.pair AND h.timeframe=s.timeframe AND h.provider=s.provider
    WHERE s.pair=?1 AND s.timeframe=?2`).bind(pair,timeframe).all();
  const providers=[];
  for(const r of results) {
    // First and last are single index seeks on the primary key; only the count is limited to the window.
    const edge=async(order)=>database.prepare(`SELECT candle_at,fetched_at FROM fx_candle_observations
      WHERE pair=?1 AND timeframe=?2 AND provider=?3 ORDER BY candle_at ${order} LIMIT 1`).bind(pair,timeframe,r.provider).first();
    const [first,last,counted]=[await edge('ASC'),await edge('DESC'),await database.prepare(`SELECT COUNT(*) AS candles,MAX(fetched_at) AS last_update
      FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2 AND provider=?3 AND candle_at>=?4`).bind(pair,timeframe,r.provider,windowFrom).first()];
    const lastUpdate=Number(counted?.last_update??last?.fetched_at)||null;
    providers.push({provider:r.provider,candles:Number(counted?.candles)||0,firstAt:first?Number(first.candle_at):null,lastAt:last?Number(last.candle_at):null,
      lastUpdate,freshnessSeconds:lastUpdate==null?null:Math.max(0,Math.round((now-lastUpdate)/1000)),failures:Number(r.failures)||0,successfulFetches:Number(r.successes)||0,
      reliabilityPercent:(Number(r.successes)+Number(r.failures||0))>0?Math.round(Number(r.successes)/(Number(r.successes)+Number(r.failures||0))*100):null,
      historicalBackfill:{oldestAt:r.history_oldest_at==null?null:Number(r.history_oldest_at),complete:Number(r.history_complete)===1}});
  }
  const windowed=await database.prepare(`SELECT COUNT(DISTINCT candle_at) AS candles,MAX(candle_at) AS last_at,MAX(fetched_at) AS last_update
    FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2 AND candle_at>=?3`).bind(pair,timeframe,windowFrom).first();
  const edge=async(order)=>database.prepare(`SELECT candle_at,fetched_at FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2
    ORDER BY candle_at ${order} LIMIT 1`).bind(pair,timeframe).first();
  const [oldest,newest]=[await edge('ASC'),await edge('DESC')];
  const merged={candles:windowed?.candles,first_at:oldest?.candle_at??null,last_at:newest?.candle_at??null,last_update:windowed?.last_update??newest?.fetched_at};
  const comparison=await database.prepare(`SELECT a.provider AS provider_a,b.provider AS provider_b,COUNT(*) AS overlap,
    AVG(ABS(a.close-b.close)/((a.close+b.close)/2)*10000) AS avg_abs_bps,
    MAX(ABS(a.close-b.close)/((a.close+b.close)/2)*10000) AS max_abs_bps
    FROM fx_candle_observations a JOIN fx_candle_observations b
    ON a.pair=b.pair AND a.timeframe=b.timeframe AND a.candle_at=b.candle_at AND a.provider<b.provider
    WHERE a.pair=?1 AND a.timeframe=?2 AND a.candle_at>=?3 AND a.provider<>'bitget_cfd' AND b.provider<>'bitget_cfd'
    GROUP BY a.provider,b.provider`).bind(pair,timeframe,windowFrom).all();
  const latest=Number(merged?.last_at)||0, barMs=INTERVAL_MS[timeframe];
  const timeline=await database.prepare('SELECT DISTINCT candle_at FROM fx_candle_observations WHERE pair=?1 AND timeframe=?2 AND candle_at>=?3 ORDER BY candle_at ASC').bind(pair,timeframe,windowFrom).all();
  const missingRanges=[]; let missingCount=0, gapStart=null, gapEnd=null;
  const flushGap=()=>{if(gapStart!=null && missingRanges.length<100) missingRanges.push({from:gapStart,to:gapEnd});gapStart=null;gapEnd=null;};
  const stamps=(timeline.results||[]).map(r=>Number(r.candle_at));
  for(let i=1;i<stamps.length;i++){
    for(let t=stamps[i-1]+barMs;t<stamps[i];t+=barMs){
      missingCount++;
      if(gapStart==null) gapStart=t;
      gapEnd=t;
    }
    if(gapEnd!=null) flushGap();
  }
  const marketOpen=true;
  const staleAfter=barMs*2+60_000;
  const missingEstimate=merged?.first_at==null?null:missingCount;
  const scope={bars:full?null:HEALTH_WINDOW_BARS,from:windowFrom};
  const observations=providers.reduce((n,p)=>n+p.successfulFetches,0), failures=providers.reduce((n,p)=>n+p.failures,0);
  const reliability=observations+failures>0?Math.round(observations/(observations+failures)*100):null;
  return {pair,timeframe,checkedAt:now,coverage:{candles:Number(merged?.candles)||0,firstAt:Number(merged?.first_at)||null,lastAt:latest||null,
    lastUpdate:Math.max(Number(merged?.last_update)||0,...providers.map(p=>p.lastUpdate||0))||null,estimatedMissingCandles:missingEstimate,scope},providers,
    freshness:{marketOpen,ageSeconds:latest?Math.max(0,Math.round((now-latest)/1000)):null,stale:!latest||(now-latest>staleAfter)},
    missingRanges,providerComparisons:(comparison.results||[]).map(r=>({providerA:r.provider_a,providerB:r.provider_b,overlappingCandles:Number(r.overlap),averageAbsoluteDifferenceBps:Number(r.avg_abs_bps)||0,maximumAbsoluteDifferenceBps:Number(r.max_abs_bps)||0})),
    sourceReliabilityPercent:reliability,status:!latest?'no_history':(now-latest>staleAfter)?'stale':'available'};
}
