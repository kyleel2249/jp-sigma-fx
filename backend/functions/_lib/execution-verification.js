// End-to-end execution verification: one record per order intent, eight stages, each with a status, a timestamp and a
// failure reason. Exchange stages are advanced only from Bitget's own responses; anything the phone reports is labelled
// as reported, never as proven. Every write is best effort: recording can never block, delay a retry of, or place an order.
import { bitgetHeaders } from './sign.js';
import { bitgetFetch } from './bitget.js';
import { bitgetFetch as boundedFetch } from './bitget-net.js';
import { stopLossEnabled } from './stop-policy.js';

export const STAGES = Object.freeze(['MARKET_DATA', 'SIGNAL', 'STRATEGY_VALIDATION', 'ORDER_SUBMISSION',
  'EXCHANGE_CONFIRMATION', 'POSITION_MANAGEMENT', 'TRADE_CLOSURE', 'RECONCILIATION']);
export const STATUS = Object.freeze({ PASSED: 'PASSED', FAILED: 'FAILED', PENDING: 'PENDING', NOT_REACHED: 'NOT_REACHED', NOT_OBSERVED: 'NOT_OBSERVED' });

const NOT_FOUND = /not\s*exist|not\s*found/i;
const MINUTE = 60_000;
const MAX_AGE_MS = 30 * 86_400_000;
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const round = (v) => Math.round(v * 1e8) / 1e8;

export const bound = (env) => Boolean(env?.LEDGER_DB && typeof env.LEDGER_DB.prepare === 'function');

export function newStages(now) {
  return Object.fromEntries(STAGES.map((s) => [s, { status: STATUS.PENDING, at: now, reason: null, evidence: null }]));
}

/** PASSED is final. The timestamp moves only when the status or the reason changes. */
export function setStage(stages, name, status, reason = null, evidence = null, now = Date.now()) {
  const current = stages[name];
  if (current?.status === STATUS.PASSED) return false;
  const why = reason ? String(reason).slice(0, 300) : null;
  if (current && current.status === status && current.reason === why) return false;
  stages[name] = { status, at: now, reason: why, evidence: evidence ?? current?.evidence ?? null };
  return true;
}

/** Marks every still-pending stage after [from] as not reached. */
export function stopAfter(stages, from, now) {
  for (const s of STAGES.slice(STAGES.indexOf(from) + 1)) {
    if (stages[s].status === STATUS.PENDING) setStage(stages, s, STATUS.NOT_REACHED, `stopped at ${from}`, null, now);
  }
}

export function outcomeOf(stages, open) {
  const all = STAGES.map((s) => stages[s].status);
  if (all.every((s) => s === STATUS.PASSED)) return 'VERIFIED';
  if (open) return 'IN_PROGRESS';
  return all.includes(STATUS.FAILED) ? 'FAILED' : 'INCOMPLETE';
}

export async function loadRun(env, uid, clientOrderId) {
  if (!bound(env)) return null;
  try {
    const row = await env.LEDGER_DB.prepare('SELECT * FROM execution_runs WHERE uid = ?1 AND client_order_id = ?2').bind(uid, clientOrderId).first();
    return row ? fromRow(row) : null;
  } catch { return null; }
}

const fromRow = (r) => ({ ...r, stages: JSON.parse(r.stages_json), open: Number(r.is_open) === 1 });

export async function saveRun(env, run, now = Date.now()) {
  if (!bound(env)) return false;
  try {
    await env.LEDGER_DB.prepare(`INSERT INTO execution_runs
      (uid, client_order_id, symbol, side, origin, exchange_client_oid, exchange_order_id, filled_size, avg_price, filled_at, stages_json, outcome, is_open, created_at, updated_at, checked_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
      ON CONFLICT(uid, client_order_id) DO UPDATE SET exchange_client_oid=excluded.exchange_client_oid,
        exchange_order_id=excluded.exchange_order_id, filled_size=excluded.filled_size, avg_price=excluded.avg_price,
        filled_at=excluded.filled_at, stages_json=excluded.stages_json, outcome=excluded.outcome, is_open=excluded.is_open,
        updated_at=excluded.updated_at, checked_at=excluded.checked_at`)
      .bind(run.uid, run.client_order_id, run.symbol, run.side, run.origin, run.exchange_client_oid ?? null,
        run.exchange_order_id ?? null, run.filled_size ?? null, run.avg_price ?? null, run.filled_at ?? null,
        JSON.stringify(run.stages), outcomeOf(run.stages, run.open), run.open ? 1 : 0, run.created_at ?? now, now, run.checked_at ?? 0).run();
    return true;
  } catch { return false; }
}

export function newRun({ uid, clientOrderId, symbol, side, origin }, now = Date.now()) {
  return { uid, client_order_id: clientOrderId, symbol, side, origin, stages: newStages(now), open: true, created_at: now };
}

export const recordable = (body) => /^[A-Za-z0-9_-]{8,50}$/.test(String(body?.clientOrderId || '')) &&
  /^[A-Z0-9]{3,20}$/.test(String(body?.symbol || '')) && ['LONG', 'SHORT'].includes(body?.side);

/** What the phone says it saw. The server does not recompute the H4/H1/M5 signal, and the record says so. */
export function signalStage(stages, body, now) {
  const e = body?.sessionEvidence || {};
  const evidence = {
    source: 'reported_by_app', strategyId: body?.strategyId || null, botId: body?.botId || null, setupType: body?.setupType || e.setupType || null,
  };
  const required = body?.strategyId === 'FOREX:SCALP_EMA_MOMENTUM'
    ? ['m5Trend', 'm1Pullback', 'm1Momentum'] : ['h1CloseBreakout', 'm5Retest', 'm5Rejection'];
  for (const k of required) evidence[k] = e[k] === true;
  if (!body?.strategyId) return setStage(stages, 'SIGNAL', STATUS.FAILED, 'no strategy signal attached to this order', evidence, now);
  const missing = required.filter((k) => !evidence[k]);
  return setStage(stages, 'SIGNAL', missing.length ? STATUS.FAILED : STATUS.PASSED,
    missing.length ? `the app did not report: ${missing.join(', ')}` : null, evidence, now);
}

/** Wraps fetch so the real Bitget answers can be kept as evidence. Headers and request bodies are never kept. */
export function tapFetch(fetchImpl, calls) {
  return async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = String(init?.method || 'GET').toUpperCase();
    try {
      const response = await fetchImpl(input, init);
      const j = typeof response.clone === 'function' ? await response.clone().json().catch(() => null) : null;
      const row = Array.isArray(j?.data) ? j.data[0] : j?.data;
      calls.push({ path, method, http: response.status, code: j?.code ?? null, msg: j?.msg ? String(j.msg).slice(0, 120) : null,
        requestTime: num(j?.requestTime), orderId: row?.orderId ? String(row.orderId) : null, lastPr: num(row?.lastPr), at: Date.now() });
      return response;
    } catch (error) {
      calls.push({ path, method, http: null, code: null, msg: String(error?.message || error).slice(0, 120), at: Date.now() });
      throw error;
    }
  };
}

const isPlace = (c) => c.method === 'POST' && /\/(order|trade)\/place-order$/.test(c.path);
const describe = (c) => (c ? `Bitget HTTP ${c.http ?? 'none'} code ${c.code ?? 'none'}${c.msg ? `: ${c.msg}` : ''}` : null);

/** Turns one handled /api/orders request into the first four stages. */
export function runFromOrderRequest({ uid, body, status, payload, calls, strategyErrors }, now = Date.now()) {
  const run = newRun({ uid, clientOrderId: body.clientOrderId, symbol: body.symbol, side: body.side, origin: 'server_order' }, now);
  const s = run.stages;
  const ticker = calls.find((c) => c.path.endsWith('/market/ticker') || c.path.endsWith('/market/tickers'));
  if (ticker?.code === '00000' && ticker.lastPr > 0) setStage(s, 'MARKET_DATA', STATUS.PASSED, null, ticker, now);
  else if (ticker) setStage(s, 'MARKET_DATA', STATUS.FAILED, describe(ticker), ticker, now);
  else setStage(s, 'MARKET_DATA', STATUS.NOT_OBSERVED, 'the request was refused before market data was read', null, now);
  signalStage(s, body, now);

  const placed = [...calls].reverse().find(isPlace);
  const ok = status >= 200 && status < 300 && payload?.ok === true;
  const reached = ok || placed || ticker;
  if (strategyErrors?.length) setStage(s, 'STRATEGY_VALIDATION', STATUS.FAILED, strategyErrors.join('; '), null, now);
  else if (reached) setStage(s, 'STRATEGY_VALIDATION', STATUS.PASSED, null, { checks: 'strategy identity, instrument, direction and order shape' }, now);
  else setStage(s, 'STRATEGY_VALIDATION', STATUS.NOT_OBSERVED, 'the request was refused before strategy validation completed', null, now);

  if (ok) {
    run.exchange_order_id = payload.exchangeOrderId ? String(payload.exchangeOrderId) : null;
    run.exchange_client_oid = payload.exchangeClientOrderId || null;
    setStage(s, 'ORDER_SUBMISSION', STATUS.PASSED, null, placed || { note: 'found on Bitget by reconciliation' }, now);
    return run;
  }
  const reason = payload?.error || `http_${status}`;
  const unknown = /outcome_unknown|exchange_unreachable/.test(reason) && Boolean(placed);
  if (unknown) {
    run.exchange_client_oid = payload?.exchangeClientOrderId || null;
    setStage(s, 'ORDER_SUBMISSION', STATUS.PENDING, `outcome unknown (${reason}); not resubmitted, checking Bitget`, placed, now);
  } else {
    // Bitget's answer to the order itself is the reason; a later lookup that finds nothing is not.
    const last = placed && placed.code !== '00000' ? placed : [...calls].reverse().find((c) => c.code !== '00000');
    setStage(s, 'ORDER_SUBMISSION', STATUS.FAILED, [reason, describe(last)].filter(Boolean).join(' | '), last || null, now);
    stopAfter(s, 'ORDER_SUBMISSION', now);
    run.open = false;
  }
  return run;
}

/** A signed Bitget GET. In unified-account mode bitgetFetch translates it to the v3 equivalent. */
export async function signedGet(env, base, requestPath, fetchImpl) {
  const headers = await bitgetHeaders({
    apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY || env.BITGET_API_SECRET, passphrase: env.BITGET_API_PASSPHRASE,
    method: 'GET', requestPath,
  });
  const bounded = fetchImpl || ((url, init) => boundedFetch(url, init));
  const response = await bitgetFetch(env, bounded)(`${base}${requestPath}`, { headers });
  const body = await response.json().catch(() => null);
  return { ok: response.ok && body?.code === '00000', http: response.status, code: body?.code ?? null, msg: String(body?.msg || '').slice(0, 120), data: body?.data };
}

const failureText = (r) => `Bitget HTTP ${r.http} code ${r.code ?? 'none'}${r.msg ? `: ${r.msg}` : ''}`;

export async function checkConfirmation(run, env, base, now, fetchImpl) {
  const compact = run.client_order_id.replaceAll('-', '');
  const ids = run.exchange_client_oid ? [run.exchange_client_oid] : [...new Set([compact, run.client_order_id, `${compact.slice(0, 31)}m`])];
  let answer = null;
  let missing = 0;
  for (const id of ids) {
    const r = await signedGet(env, base, `/api/v2/mix/order/detail?symbol=${run.symbol}&productType=USDT-FUTURES&clientOid=${encodeURIComponent(id)}`, fetchImpl);
    if (r.ok && r.data?.orderId) {
      answer = r;
      run.exchange_client_oid = id;
      // A cancelled post-only attempt is not the answer when its market fallback exists.
      if (!String(r.data.state || '').startsWith('cancel') || Number(r.data.baseVolume) > 0) break;
    } else if (NOT_FOUND.test(r.msg)) missing += 1;
    else if (!answer) answer = r;
  }
  const s = run.stages;
  if (answer?.data?.orderId) {
    const d = answer.data;
    const state = String(d.state || d.status || '').toLowerCase();
    const filled = Number(d.baseVolume) || 0;
    const evidence = { orderId: String(d.orderId), state, filledSize: filled, avgPrice: num(d.priceAvg) };
    run.exchange_order_id = String(d.orderId);
    setStage(s, 'ORDER_SUBMISSION', STATUS.PASSED, null, evidence, now);
    if (filled > 0 && (state === 'filled' || state === 'partially_filled' || state.startsWith('cancel'))) {
      run.filled_size = filled;
      run.avg_price = num(d.priceAvg);
      run.filled_at = num(d.uTime) || num(d.updatedTime) || num(d.cTime) || num(d.createdTime) || now;
      setStage(s, 'EXCHANGE_CONFIRMATION', STATUS.PASSED, null, evidence, now);
    } else if (state.startsWith('cancel') || state === 'rejected') {
      setStage(s, 'EXCHANGE_CONFIRMATION', STATUS.FAILED, `Bitget reports ${state} with nothing filled`, evidence, now);
      stopAfter(s, 'EXCHANGE_CONFIRMATION', now);
      run.open = false;
    } else setStage(s, 'EXCHANGE_CONFIRMATION', STATUS.PENDING, `Bitget order state is ${state || 'unknown'}; not filled yet`, evidence, now);
  } else if (missing === ids.length && now - run.created_at > 2 * MINUTE) {
    setStage(s, 'ORDER_SUBMISSION', STATUS.FAILED, 'Bitget has no record of this order', null, now);
    setStage(s, 'EXCHANGE_CONFIRMATION', STATUS.FAILED, 'Bitget has no record of this order', null, now);
    stopAfter(s, 'EXCHANGE_CONFIRMATION', now);
    run.open = false;
  } else {
    setStage(s, 'EXCHANGE_CONFIRMATION', STATUS.PENDING, answer ? failureText(answer) : 'order not visible on Bitget yet', null, now);
  }
}

/** Compares Bitget's fills with Bitget's closed-position record for the same position. */
export function reconcile(run, row, fills) {
  const long = run.side === 'LONG';
  const mine = fills.filter((f) => !f.symbol || f.symbol === run.symbol);
  const kind = (f) => {
    const trade = String(f.tradeSide || '').toLowerCase();
    const side = String(f.side || '').toLowerCase();
    const hedgeClassic = String(f.posMode || '') === 'hedge_mode';
    if (trade.includes('close')) return side === ((long === hedgeClassic) ? 'buy' : 'sell') ? 'close' : 'other';
    if (trade === 'open') return side === (long ? 'buy' : 'sell') ? 'open' : 'other';
    return side === (long ? 'buy' : 'sell') ? 'open' : 'close';
  };
  const sum = (list, key) => round(list.reduce((t, f) => t + (Number(f[key]) || 0), 0));
  const entry = mine.filter((f) => String(f.orderId) === String(run.exchange_order_id));
  const closes = mine.filter((f) => kind(f) === 'close');
  const fees = round(mine.filter((f) => kind(f) !== 'other').reduce((t, f) =>
    t + (f.feeDetail || []).reduce((a, d) => a + Math.abs(Number(d.totalFee) || 0), 0), 0));
  const figures = {
    grossPnl: num(row.pnl), netProfit: num(row.netProfit), funding: num(row.totalFunding), feesFromFills: fees,
    entryFillSize: sum(entry, 'baseVolume'), orderFilledSize: run.filled_size, closeFillSize: sum(closes, 'baseVolume'),
    positionClosedSize: num(row.closeTotalPos), fillPnl: sum(closes, 'profit'),
    openPrice: num(row.openAvgPrice), closePrice: num(row.closeAvgPrice),
    positionSharedWithOtherOrders: num(row.openTotalPos) !== null && num(row.openTotalPos) > (run.filled_size || 0) + 1e-8,
  };
  const mismatches = [];
  if (Math.abs(figures.entryFillSize - (run.filled_size || 0)) > 1e-8) mismatches.push(`entry fills ${figures.entryFillSize} != order filled ${run.filled_size}`);
  if (figures.positionClosedSize === null || Math.abs(figures.closeFillSize - figures.positionClosedSize) > 1e-8) mismatches.push(`closing fills ${figures.closeFillSize} != position closed ${figures.positionClosedSize}`);
  if (figures.grossPnl === null || Math.abs(figures.fillPnl - figures.grossPnl) > Math.max(0.01, Math.abs(figures.grossPnl) * 0.01)) mismatches.push(`fill P&L ${figures.fillPnl} != position P&L ${figures.grossPnl}`);
  return { ok: mismatches.length === 0, mismatches, figures };
}

async function checkPosition(run, env, base, now, fetchImpl) {
  const s = run.stages;
  const since = run.filled_at || run.created_at;
  // History first: a position that already closed must not be mistaken for a later one on the same side.
  const history = await signedGet(env, base, `/api/v2/mix/position/history-position?productType=USDT-FUTURES&symbol=${run.symbol}&limit=20&startTime=${run.created_at - MINUTE}`, fetchImpl);
  if (!history.ok) return setStage(s, 'TRADE_CLOSURE', STATUS.PENDING, failureText(history), null, now);
  const hold = run.side === 'LONG' ? 'long' : 'short';
  const row = (history.data?.list || [])
    .filter((p) => p.symbol === run.symbol && p.holdSide === hold && Number(p.ctime) <= since + MINUTE && Number(p.utime) >= since - 5_000)
    .sort((a, b) => Number(a.utime) - Number(b.utime))[0];

  if (!row) {
    const all = await signedGet(env, base, '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT', fetchImpl);
    if (!all.ok) return setStage(s, 'POSITION_MANAGEMENT', STATUS.PENDING, failureText(all), null, now);
    const p = (Array.isArray(all.data) ? all.data : []).find((x) => x.symbol === run.symbol && x.holdSide === hold && Number(x.total) > 0);
    if (!p) {
      const late = now - since > 10 * MINUTE;
      setStage(s, 'TRADE_CLOSURE', late ? STATUS.FAILED : STATUS.PENDING, 'position is in neither the open nor the closed list on Bitget', null, now);
      if (late) { stopAfter(s, 'TRADE_CLOSURE', now); run.open = false; }
      return;
    }
    const tp = Number(p.takeProfit) > 0;
    const sl = Number(p.stopLoss) > 0;
    const evidence = { size: num(p.total), entryPrice: num(p.openPriceAvg), takeProfit: num(p.takeProfit), stopLoss: num(p.stopLoss), stopLossPolicy: stopLossEnabled(env) ? 'required' : 'disabled_by_setting' };
    const missing = [!tp && 'take-profit', stopLossEnabled(env) && !sl && 'stop-loss'].filter(Boolean);
    setStage(s, 'POSITION_MANAGEMENT', missing.length ? STATUS.FAILED : STATUS.PASSED,
      missing.length ? `open on Bitget without an exchange-attached ${missing.join(' or ')}` : null, evidence, now);
    setStage(s, 'TRADE_CLOSURE', STATUS.PENDING, 'position is still open', null, now);
    return;
  }

  setStage(s, 'POSITION_MANAGEMENT', s.POSITION_MANAGEMENT.status === STATUS.FAILED ? STATUS.FAILED : STATUS.NOT_OBSERVED,
    s.POSITION_MANAGEMENT.status === STATUS.FAILED ? s.POSITION_MANAGEMENT.reason : 'the position closed before it was observed open', null, now);
  setStage(s, 'TRADE_CLOSURE', STATUS.PASSED, null,
    { closePrice: num(row.closeAvgPrice), closedSize: num(row.closeTotalPos), netProfit: num(row.netProfit), closedAt: num(row.utime) }, now);

  const start = Math.min(Number(row.ctime), run.created_at) - 5_000;
  const end = Number(row.utime) + 5_000;
  const fills = await signedGet(env, base, `/api/v2/mix/order/fills?productType=USDT-FUTURES&symbol=${run.symbol}&startTime=${start}&endTime=${end}&limit=100`, fetchImpl);
  if (!fills.ok) return setStage(s, 'RECONCILIATION', STATUS.PENDING, failureText(fills), null, now);
  const list = fills.data?.fillList || [];
  const result = reconcile(run, row, list);
  const settling = now - Number(row.utime) < 5 * MINUTE;
  const truncated = list.length >= 100;
  if (result.ok && !truncated) setStage(s, 'RECONCILIATION', STATUS.PASSED, null, result.figures, now);
  else {
    const why = truncated ? 'fill history has 100 or more rows; totals cannot be proven from one page' : result.mismatches.join('; ');
    setStage(s, 'RECONCILIATION', settling ? STATUS.PENDING : STATUS.FAILED, why, result.figures, now);
  }
  if (s.RECONCILIATION.status !== STATUS.PENDING) run.open = false;
}

/** Asks Bitget for the next unproven stages of one run. Never places, changes or cancels anything. */
export async function advanceRun(run, env, base, { now = Date.now(), fetchImpl } = {}) {
  run.checked_at = now;
  try {
    if (run.stages.EXCHANGE_CONFIRMATION.status !== STATUS.PASSED) await checkConfirmation(run, env, base, now, fetchImpl);
    if (run.open && run.stages.EXCHANGE_CONFIRMATION.status === STATUS.PASSED) await checkPosition(run, env, base, now, fetchImpl);
  } catch (error) {
    const stage = STAGES.find((s) => run.stages[s].status === STATUS.PENDING);
    if (stage) setStage(run.stages, stage, STATUS.PENDING, `Bitget check failed: ${String(error?.message || error).slice(0, 120)}`, null, now);
  }
  if (run.open && now - run.created_at > MAX_AGE_MS) run.open = false;
  return run;
}

export async function listRuns(env, uid, { limit = 30, openOnly = false } = {}) {
  if (!bound(env)) return { ok: false, error: 'ledger_not_configured' };
  try {
    const sql = openOnly
      ? 'SELECT * FROM execution_runs WHERE uid = ?1 AND is_open = 1 ORDER BY checked_at ASC LIMIT ?2'
      : 'SELECT * FROM execution_runs WHERE uid = ?1 ORDER BY created_at DESC LIMIT ?2';
    const { results } = await env.LEDGER_DB.prepare(sql).bind(uid, limit).all();
    return { ok: true, runs: (results || []).map(fromRow) };
  } catch { return { ok: false, error: 'verification_store_unavailable' }; }
}

/** Per-stage totals. The pipeline is proven only once at least one order passed all eight stages. */
export function summarize(runs) {
  const stages = STAGES.map((stage) => {
    const counts = { stage, PASSED: 0, FAILED: 0, PENDING: 0, NOT_REACHED: 0, NOT_OBSERVED: 0, lastFailure: null };
    for (const run of runs) {
      const s = run.stages[stage];
      counts[s.status] += 1;
      if (s.status === STATUS.FAILED && (!counts.lastFailure || s.at > counts.lastFailure.at)) counts.lastFailure = { at: s.at, reason: s.reason };
    }
    return counts;
  });
  const verified = runs.filter((r) => outcomeOf(r.stages, r.open) === 'VERIFIED').length;
  const furthest = [...stages].reverse().find((s) => s.PASSED > 0)?.stage || null;
  return { runs: runs.length, verified, pipelineProven: verified > 0, furthestStagePassed: furthest, stages };
}
