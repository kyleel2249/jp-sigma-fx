import { stopLossEnabled } from '../../_lib/stop-policy.js';
import { bitgetHeaders } from '../../_lib/sign.js';
import { normalizeBitgetPositions } from '../../_lib/positions.js';
import { resolveBitgetBaseUrl } from '../orders.js';
import { trailingStopAllowed } from '../positions.js';
import { bitgetFetch } from '../../_lib/bitget.js';
import { allowedSymbolsForSignals, isTradableSymbol } from '../../_lib/trading-universe.js';
import { isListedForexPerpetual } from '../../_lib/forex-market.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Returns every evaluated signal gate, not just a null result. This lets the scheduler
 * persist why an idea was discarded without weakening any existing validation.
 */
export function explainSignalValidation(s, now = Date.now(), allowed = undefined) {
  const symbol = String(s?.symbol || "");
  const side = String(s?.side || "");
  const botId = String(s?.botId || "");
  const barT = Number(s?.barT);
  const score = Number(s?.score);
  const tpPercent = Number(s?.tpPercent);
  const slPercent = Number(s?.slPercent);
  const strategyTags = Array.isArray(s?.tags) ? s.tags.map(String) : [];
  const checks = [
    { filter: "signal_shape", passed: Boolean(s && /^[A-Z0-9]{3,20}$/.test(symbol) && ["LONG", "SHORT"].includes(side) && /^[a-z_]{3,30}$/.test(botId)), observed: { symbol, side, botId }, requirement: "valid symbol, LONG/SHORT direction and bot id" },
    { filter: "instrument_universe", passed: isListedForexPerpetual(symbol), observed: symbol, requirement: "listed approved FX or Gold perpetual instrument" },
    { filter: "user_pair_selection", passed: isTradableSymbol(symbol, allowed), observed: symbol, requirement: "instrument enabled in owner's selected pair list" },
    { filter: "dedicated_strategy", passed:
      (symbol === "GBPUSDUSDT" && botId === "day_vector" && strategyTags.includes("forex_mtf_break_retest")) ||
      (symbol === "XAUUSDT" && botId === "gold_day" && strategyTags.includes("gold_day")) ||
      (symbol === "XAUUSDT" && botId === "gold_scalper" && strategyTags.includes("gold_scalp")),
      observed: { symbol, botId, strategyTags },
      requirement: "GBPUSD MTF, Gold MTF day, or Gold EMA scalping signal from its assigned agent" },
    { filter: "signal_freshness", passed: Number.isFinite(barT) && barT > 0 && barT <= now && now - barT <= 40 * 60_000, observed: { barT: Number.isFinite(barT) ? barT : null, ageMs: Number.isFinite(barT) ? now - barT : null }, requirement: "closed signal bar no older than 40 minutes and not in the future" },
    { filter: "signal_score", passed: Number.isFinite(score) && score >= 0 && score <= 100, observed: Number.isFinite(score) ? score : null, requirement: "score between 0 and 100" },
    { filter: "take_profit_geometry", passed: Number.isFinite(tpPercent) && tpPercent > 0 && tpPercent < 50, observed: Number.isFinite(tpPercent) ? tpPercent : null, requirement: "TP percentage greater than 0 and below 50" },
    { filter: "existing_stop_geometry_input", passed: Number.isFinite(slPercent) && slPercent > 0 && slPercent < 25, observed: Number.isFinite(slPercent) ? slPercent : null, requirement: "existing strategy stop-distance input greater than 0 and below 25; this is not an instruction to enable SL" },
  ];
  const failed = checks.filter((c) => !c.passed);
  if (failed.length) return { signal: null, classification: "discarded", reason: failed.map((c) => c.filter).join(", "), checks };
  const tags = Array.isArray(s.tags) ? s.tags.map(String).filter((t) => /^[a-z0-9_]{1,40}$/.test(t)).slice(0, 20) : [];
  const out = { symbol, side, botId, barT, score, tpPercent, slPercent, tags };
  const consensus = Number(s.consensus);
  if (s.consensus !== undefined && consensus >= 0 && consensus <= 100) out.consensus = Math.round(consensus);
  for (const key of ["supporters", "dissenters"]) {
    if (Array.isArray(s[key])) out[key] = s[key].map(String).filter((n) => /^[A-Za-z]{2,20}$/.test(n)).slice(0, 5);
  }
  return { signal: out, classification: "accepted", reason: "all signal validation filters passed", checks };
}

export function validateSignal(s, now = Date.now(), allowed = undefined) {
  return explainSignalValidation(s, now, allowed).signal;
}

export async function notifyTelegram(env, text, fetchImpl = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  try {
    const r = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 1000) }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** The break-even stop the server may place once a position has moved far enough, or null. */
export function guardStop(position, armPct, trailPct = 0.25) {
  if (!(position?.entryPrice > 0) || !(position.markPrice > 0) ||
      !(armPct > 0.15) || !(trailPct > 0 && trailPct < 2)) return null;
  const dir = position.side === 'LONG' ? 1 : -1;
  const movePct = dir * (position.markPrice / position.entryPrice - 1) * 100;
  if (movePct < armPct) return null;
  // Trail from the current favorable extreme. The shared TPSL validator makes this ratchet-only:
  // a pullback can never lower an existing stop, and the stop must lock profit after costs.
  const stop = position.markPrice * (1 - dir * trailPct / 100);
  return trailingStopAllowed(position.side, stop, position) ? stop : null;
}

/** Server-side position guardian: only ever adds or tightens a profit-locking stop. Never opens or closes a position. */
export async function runGuard(env, fetchImpl = fetch) {
  if (!stopLossEnabled(env) || env.DEPT_GUARD_ENABLED !== 'true' || env.TRADING_MODE !== 'live' || env.LIVE_TRADING_ENABLED !== 'true') {
    return { enabled: false, moved: [] };
  }
  if (!env.BITGET_API_KEY || !env.BITGET_SECRET_KEY || !env.BITGET_API_PASSPHRASE) return { enabled: true, error: 'bitget_credentials_not_configured', moved: [] };
  const endpoint = resolveBitgetBaseUrl(env.BITGET_BASE_URL);
  if (!endpoint.ok) return { enabled: true, error: endpoint.error, moved: [] };
  fetchImpl = bitgetFetch(env, fetchImpl);
  const credentials = { apiKey: env.BITGET_API_KEY, apiSecret: env.BITGET_SECRET_KEY, passphrase: env.BITGET_API_PASSPHRASE };
  const listPath = '/api/v2/mix/position/all-position?productType=USDT-FUTURES&marginCoin=USDT';
  const listHeaders = await bitgetHeaders({ ...credentials, method: 'GET', requestPath: listPath });
  const listResponse = await fetchImpl(`${endpoint.base}${listPath}`, { headers: listHeaders });
  const positions = normalizeBitgetPositions(await listResponse.json().catch(() => null));
  if (!listResponse.ok || !positions) return { enabled: true, error: 'bitget_positions_unavailable', moved: [] };
  const moved = [];
  for (const p of positions) {
    const stop = guardStop(p, Number(env.DEPT_GUARD_ARM_PCT || 0.4), Number(env.DEPT_GUARD_TRAIL_PCT || 0.25));
    if (stop === null) continue;
    const contract = await fetchImpl(`${endpoint.base}/api/v2/mix/market/contracts?productType=USDT-FUTURES&symbol=${p.symbol}`);
    const places = Number((await contract.json().catch(() => null))?.data?.[0]?.pricePlace);
    if (!Number.isInteger(places) || places < 0 || places > 12) continue;
    const roundedStop = Number(stop.toFixed(places));
    if (!trailingStopAllowed(p.side, roundedStop, p)) continue;
    const path = '/api/v2/mix/order/place-tpsl-order';
    const body = JSON.stringify({
      productType: 'USDT-FUTURES', symbol: p.symbol, marginCoin: 'USDT', planType: 'pos_loss',
      holdSide: p.side.toLowerCase(), triggerPrice: roundedStop.toFixed(places), triggerType: 'mark_price', executePrice: '0',
      clientOid: `guard_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`,
    });
    const headers = await bitgetHeaders({ ...credentials, requestPath: path, body });
    const response = await fetchImpl(`${endpoint.base}${path}`, { method: 'POST', headers, body });
    const ok = response.ok && (await response.json().catch(() => null))?.code === '00000';
    if (ok) moved.push({ symbol: p.symbol, side: p.side, stop: roundedStop.toFixed(places) });
  }
  return { enabled: true, moved };
}

/**
 * POST /api/strategy/dept-run, called by the scheduled runner. Journals Day squad signals, alerts the owner and runs the
 * position guardian. It places no entry orders: automated Live entries must pass the session approval gate in /api/orders.
 */
/** Internal runner bootstrap: return only the selected symbol union; an empty selection means scan nothing. */
export async function onRequestGet({ request, env }) {
  const expected = env.DEPT_RUNNER_TOKEN;
  const supplied = request.headers.get('x-dept-runner-token') || '';
  if (!expected || expected.length < 32 || !safeEqual(supplied, expected)) return json({ ok: false, error: 'unauthorized_runner' }, 401);
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);
  try {
    const symbols = await allowedSymbolsForSignals(env);
    return json({ ok: true, symbols });
  } catch {
    return json({ ok: false, error: 'selected_pairs_unavailable' }, 502);
  }
}

export async function onRequestPost({ request, env }) {
  const expected = env.DEPT_RUNNER_TOKEN;
  const supplied = request.headers.get('x-dept-runner-token') || '';
  if (!expected || expected.length < 32 || !safeEqual(supplied, expected)) return json({ ok: false, error: 'unauthorized_runner' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  if (!Array.isArray(body?.signals) || body.signals.length > 50) return json({ ok: false, error: 'invalid_signals' }, 400);
  if (!env.LEDGER_DB?.prepare) return json({ ok: false, error: 'strategy_state_database_unavailable' }, 503);
  try {
    const now = Date.now();
    let recorded = 0;
    const allowed = await allowedSymbolsForSignals(env);
    for (const raw of body.signals) {
      const validation = explainSignalValidation(raw, now, allowed);
      const s = validation.signal;
      if (!s) {
        const candidate = raw && typeof raw === "object" ? raw : {};
        const symbol = String(candidate.symbol || "").slice(0, 32);
        const botId = String(candidate.botId || "unknown").slice(0, 64);
        const candidateJson = JSON.stringify(candidate);
        const payloadJson = candidateJson.length <= 8000 ? candidateJson : JSON.stringify({ truncated: true, preview: candidateJson.slice(0, 7900) });
        const failedChecks = validation.checks.filter((c) => !c.passed);
        const classification = failedChecks.some((c) => c.filter === "signal_freshness" && Number(c.observed?.ageMs) > 40 * 60_000)
          ? "technical_failure" : "discarded";
        const ideaKey = "discard:" + await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payloadJson + ":" + Math.floor(now / 60000))).then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""));
        await env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO strategy_idea_audit
          (idea_id, created_at, mode, symbol, agent_id, direction, classification, filter_code, reason, evidence_json, payload_json)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`)
          .bind(ideaKey, now, "live", symbol, botId,
            String(candidate.side || "").slice(0, 8), classification, failedChecks.map((c) => c.filter).join(","),
            validation.reason, JSON.stringify(validation.checks), payloadJson).run();
        continue;
      }
      const insert = await env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO strategy_signals
        (signal_key, agent_id, symbol, decision, payload_json, created_at, execution_status)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'signal_only')`)
        .bind(`dept:${s.botId}:${s.symbol}:${s.barT}`, s.botId, s.symbol, s.side, JSON.stringify(s), now).run();
      if (Number(insert?.meta?.changes || 0) > 0) {
        recorded++;
        await notifyTelegram(env, `DAY SIGNAL ${s.symbol} ${s.side} (${s.botId}, score ${s.score}${s.consensus !== undefined ? `, council ${s.consensus}/100 with ${(s.supporters || []).join('+') || 'n/a'}${s.dissenters?.length ? `, dissent ${s.dissenters.join('+')}` : ''}` : ''}) TP ${s.tpPercent.toFixed(2)}% risk ${s.slPercent.toFixed(2)}%. Not auto-ordered.`);
      }
    }
    const guard = await runGuard(env);
    for (const m of guard.moved) await notifyTelegram(env, `SERVER GUARD: ${m.symbol} ${m.side} stop moved to ${m.stop}.`);
    return json({ ok: true, recorded, guard });
  } catch {
    return json({ ok: false, error: 'dept_run_failed' }, 502);
  }
}
