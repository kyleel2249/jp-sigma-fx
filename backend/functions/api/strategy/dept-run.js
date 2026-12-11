import { stopLossEnabled } from '../../_lib/stop-policy.js';
import { bitgetHeaders } from '../../_lib/sign.js';
import { normalizeBitgetPositions } from '../../_lib/positions.js';
import { resolveBitgetBaseUrl } from '../orders.js';
import { trailingStopAllowed } from '../positions.js';
import { bitgetFetch } from '../../_lib/bitget.js';
import { allowedSymbolsFor, isTradableSymbol } from '../../_lib/trading-universe.js';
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

export function validateSignal(s, now = Date.now(), allowed = undefined) {
  if (!s || !/^[A-Z0-9]{3,20}$/.test(String(s.symbol || '')) || !['LONG', 'SHORT'].includes(s.side)) return null;
  if (!/^[a-z_]{3,30}$/.test(String(s.botId || ''))) return null;
  // Bots and agents trade forex pairs only, whatever a selection or caller says.
  if (!isListedForexPerpetual(s.symbol)) return null;
  // Every bot and agent is limited to the owner's selected pairs.
  if (!isTradableSymbol(s.symbol, allowed)) return null;
  const barT = Number(s.barT); const score = Number(s.score);
  const tpPercent = Number(s.tpPercent); const slPercent = Number(s.slPercent);
  if (!(barT > 0) || barT > now || now - barT > 40 * 60_000) return null;
  if (!(score >= 0 && score <= 100) || !(tpPercent > 0 && tpPercent < 50) || !(slPercent > 0 && slPercent < 25)) return null;
  const tags = Array.isArray(s.tags) ? s.tags.map(String).filter((t) => /^[a-z0-9_]{1,40}$/.test(t)).slice(0, 20) : [];
  const out = { symbol: s.symbol, side: s.side, botId: s.botId, barT, score, tpPercent, slPercent, tags };
  // Optional Day council summary: the weighted decision behind the signal. Names are bot ids' display names only.
  const consensus = Number(s.consensus);
  if (s.consensus !== undefined && consensus >= 0 && consensus <= 100) out.consensus = Math.round(consensus);
  for (const key of ['supporters', 'dissenters']) {
    if (Array.isArray(s[key])) out[key] = s[key].map(String).filter((n) => /^[A-Za-z]{2,20}$/.test(n)).slice(0, 5);
  }
  return out;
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
    const allowed = await allowedSymbolsFor(env, String(env.GOLD_AUTOTRADE_UID || '').trim());
    for (const raw of body.signals) {
      const s = validateSignal(raw, now, allowed);
      if (!s) continue;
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
