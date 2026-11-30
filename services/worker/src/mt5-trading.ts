// MT5 order lifecycle and the automated agent cycle. Every new order: controls -> broker quote -> risk engine ->
// durable intent -> bridge. An uncertain outcome is recorded as UNKNOWN and reconciled, never re-sent.
import { bridgeRequest, Mt5Error, mt5Configured, type Mt5Account, type Mt5Candles, type Mt5Env, type Mt5OrderResult, type Mt5Position, type Mt5Quote, type Mt5Stats } from "./mt5-client.js";
import { planMt5Order, type Mt5Limits, type Mt5Plan } from "./mt5-risk.js";
import { evaluateAgent, type AgentId } from "./agents.js";

export interface Mt5TradeEnv extends Mt5Env { DB: D1Database }
export const MT5_SYMBOL_RE = /^[A-Za-z0-9._#!&+\-]{1,32}$/;
export const MT5_INTERVALS: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000 };
export const MAX_AUTOTRADE_SYMBOLS = 5;
/** After this long an intent the bridge has never seen can no longer arrive (its signature window is 30 s). */
const NEVER_ARRIVED_MS = 90_000;
const AGENTS: AgentId[] = ["trend", "momentum", "volatility", "scalping"];

export interface Mt5OrderInput { clientOrderId: string; symbol: string; side: "BUY" | "SELL"; stopPrice: number; takeProfitPrice: number; volume?: number }
export interface Mt5OrderRow { id: string; uid: string; client_order_id: string; account_key: string; symbol: string; side: string; volume: number; stop_price: number; take_profit: number | null; state: string; source: string; result_json: string; risk_json: string; created_at: string; updated_at: string }

const audit = (db: D1Database, uid: string, actor: string, type: string, details: unknown) =>
  db.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)").bind(uid, actor, type, JSON.stringify(details)).run();
const findOrder = (db: D1Database, uid: string, clientOrderId: string) =>
  db.prepare("SELECT * FROM mt5_orders WHERE uid=? AND client_order_id=?").bind(uid, clientOrderId).first<Mt5OrderRow>();
const setState = (db: D1Database, id: string, state: string, result: unknown) =>
  db.prepare("UPDATE mt5_orders SET state=?,result_json=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND state IN ('SUBMITTING','UNKNOWN')").bind(state, JSON.stringify(result), id).run();

/** Asks the bridge what happened to an unresolved order and records the answer. */
export async function reconcileMt5Order(env: Mt5TradeEnv, uid: string, row: Mt5OrderRow, confirmation?: unknown): Promise<Mt5OrderRow> {
  if (row.state !== "SUBMITTING" && row.state !== "UNKNOWN") return row;
  let result = await bridgeRequest<Mt5OrderResult>(env, "GET", "/orders/status", { query: { clientOrderId: row.client_order_id } });
  if (result.state === "UNKNOWN" && confirmation !== undefined) {
    result = await bridgeRequest<Mt5OrderResult>(env, "POST", "/orders/resolve", { body: { clientOrderId: row.client_order_id, confirmation } });
  }
  const age = Date.now() - Date.parse(row.created_at);
  const next = result.state === "FILLED" || result.state === "REJECTED" ? result.state
    : result.state === "NOT_FOUND" ? (age > NEVER_ARRIVED_MS ? "REJECTED" : row.state)
    : "UNKNOWN";
  if (next !== row.state) {
    await setState(env.DB, row.id, next, result.state === "NOT_FOUND" ? { reason: "The order never reached the bridge." } : result);
    await audit(env.DB, uid, "system", "MT5_ORDER_RECONCILED", { clientOrderId: row.client_order_id, from: row.state, to: next });
  }
  return (await findOrder(env.DB, uid, row.client_order_id)) ?? row;
}

async function loadPlan(env: Mt5TradeEnv, uid: string, input: Omit<Mt5OrderInput, "clientOrderId">) {
  const account = await bridgeRequest<Mt5Account>(env, "GET", "/account");
  if (!account.demo) throw new Mt5Error("REAL_ACCOUNT_LOCKED", "Order operations are only allowed on a broker demo account.", 423, true);
  const quote = await bridgeRequest<Mt5Quote>(env, "POST", "/orders/preview", { body: { symbol: input.symbol, side: input.side, stopLoss: input.stopPrice, takeProfit: input.takeProfitPrice } });
  const [{ positions }, stats] = await Promise.all([
    bridgeRequest<{ positions: Mt5Position[] }>(env, "GET", "/positions"),
    bridgeRequest<Mt5Stats>(env, "GET", "/stats"),
  ]);
  const accountKey = account.login + "@" + account.server;
  if (Number.isFinite(account.equity) && account.equity > 0) {
    await env.DB.prepare("INSERT INTO mt5_equity_peaks(uid,account_key,peak_equity) VALUES(?,?,?) ON CONFLICT(uid,account_key) DO UPDATE SET peak_equity=excluded.peak_equity,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE excluded.peak_equity>mt5_equity_peaks.peak_equity")
      .bind(uid, accountKey, account.equity).run();
  }
  const [controls, limits, peak] = await Promise.all([
    env.DB.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
    env.DB.prepare("SELECT max_daily_loss_bps,max_drawdown_bps,max_open_positions,max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<Mt5Limits>(),
    env.DB.prepare("SELECT peak_equity FROM mt5_equity_peaks WHERE uid=? AND account_key=?").bind(uid, accountKey).first<{ peak_equity: number }>(),
  ]);
  if (!controls || !limits) throw new Mt5Error("ACCOUNT_NOT_INITIALIZED", "Account controls are unavailable.", 409, true);
  const plan: Mt5Plan = planMt5Order({
    account, quote, positions, stats, limits, peakEquity: peak?.peak_equity ?? account.equity,
    globalEnabled: controls.enabled === 1, emergencyStop: controls.emergency_stop === 1,
    ...(input.volume !== undefined ? { requestedVolume: input.volume } : {}),
  });
  return { account, accountKey, quote, plan };
}

export async function previewMt5Order(env: Mt5TradeEnv, uid: string, input: Omit<Mt5OrderInput, "clientOrderId">) {
  const { account, quote, plan } = await loadPlan(env, uid, input);
  return { quote, plan, currency: account.currency };
}

export async function submitMt5Order(env: Mt5TradeEnv, uid: string, input: Mt5OrderInput, source: "MANUAL" | "AGENT") {
  const sameRequest = (row: Mt5OrderRow) => row.symbol === input.symbol && row.side === input.side &&
    Math.abs(row.stop_price - input.stopPrice) < 1e-4 * input.stopPrice && Math.abs((row.take_profit ?? 0) - input.takeProfitPrice) < 1e-4 * input.takeProfitPrice &&
    (input.volume === undefined || Math.abs(row.volume - input.volume) < 1e-9);
  const replay = async (row: Mt5OrderRow) => {
    if (!sameRequest(row)) throw new Mt5Error("CLIENT_ORDER_ID_REUSED", "Use a new clientOrderId when any order parameter changes.", 409, true);
    return { order: await reconcileMt5Order(env, uid, row), idempotent: true };
  };
  const prior = await findOrder(env.DB, uid, input.clientOrderId);
  if (prior) return replay(prior);

  const blocking = await env.DB.prepare("SELECT * FROM mt5_orders WHERE uid=? AND state IN ('SUBMITTING','UNKNOWN') LIMIT 1").bind(uid).first<Mt5OrderRow>();
  if (blocking) {
    const now = await reconcileMt5Order(env, uid, blocking);
    if (now.state === "SUBMITTING" || now.state === "UNKNOWN") {
      throw new Mt5Error("UNRESOLVED_MT5_ORDER", "Order " + now.client_order_id + " is unresolved. Check MetaTrader 5 and reconcile it first.", 409, true);
    }
  }

  const { accountKey, quote, plan } = await loadPlan(env, uid, input);
  if (!plan.approved) throw new Mt5Error(plan.code, plan.reason, 422, true);

  const id = crypto.randomUUID();
  // The unique partial index allows only one unresolved intent, so concurrent requests cannot both pass risk checks.
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO mt5_orders(id,uid,client_order_id,account_key,symbol,side,volume,stop_price,take_profit,state,source,risk_json,created_at) SELECT ?,?,?,?,?,?,?,?,?,'SUBMITTING',?,?,? WHERE EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND enabled=1 AND emergency_stop=0)",
  ).bind(id, uid, input.clientOrderId, accountKey, input.symbol, input.side, plan.volume, quote.stopLoss, quote.takeProfit, source,
    JSON.stringify({ riskAmount: plan.riskAmount, riskPctBps: plan.riskPctBps, referencePrice: quote.price, spreadBps: quote.spreadBps }), new Date().toISOString(), uid).run();
  if (!inserted.meta.changes) {
    const duplicate = await findOrder(env.DB, uid, input.clientOrderId);
    if (duplicate) return replay(duplicate);
    throw new Mt5Error("ORDER_CONFLICT", "Another order is in progress or trading was just disabled. Refresh and retry.", 409, true);
  }

  let state: string, result: unknown;
  try {
    const reply = await bridgeRequest<Mt5OrderResult>(env, "POST", "/orders", { timeoutMs: 15_000, body: {
      clientOrderId: input.clientOrderId, symbol: input.symbol, side: input.side, volume: plan.volume, stopLoss: quote.stopLoss, takeProfit: quote.takeProfit } });
    state = reply.state === "FILLED" || reply.state === "REJECTED" ? reply.state : "UNKNOWN";
    result = reply;
  } catch (error) {
    const known = error instanceof Mt5Error ? error : null;
    state = known?.definitive ? "REJECTED" : "UNKNOWN";
    result = { error: known?.code ?? "MT5_BRIDGE_ERROR", reason: known?.message ?? "Unexpected bridge failure" };
  }
  await setState(env.DB, id, state, result);
  await audit(env.DB, uid, source === "AGENT" ? "system" : uid, "MT5_ORDER_" + state, { clientOrderId: input.clientOrderId, symbol: input.symbol, side: input.side, volume: plan.volume, source });
  return { order: (await findOrder(env.DB, uid, input.clientOrderId))!, idempotent: false };
}

export async function runMt5AgentCycle(env: Mt5TradeEnv, uid: string) {
  const none = (status: string, reason: string) => ({ status, reason, signals: [] as unknown[], orders: [] as unknown[] });
  if (!mt5Configured(env)) return none("blocked", "MT5 bridge is not configured");
  const [controls, settings, enabled] = await Promise.all([
    env.DB.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
    env.DB.prepare("SELECT symbols,interval FROM mt5_autotrade WHERE uid=?").bind(uid).first<{ symbols: string; interval: string }>(),
    env.DB.prepare("SELECT strategy_id FROM strategy_controls WHERE uid=? AND enabled=1").bind(uid).all<{ strategy_id: string }>(),
  ]);
  if (!controls) return none("blocked", "Account controls unavailable");
  if (!controls.enabled || controls.emergency_stop) return none("paused", controls.emergency_stop ? "Emergency stop active" : "Global trading disabled");
  const symbols = (settings?.symbols ?? "").split(",").filter((s) => MT5_SYMBOL_RE.test(s)).slice(0, MAX_AUTOTRADE_SYMBOLS);
  if (!symbols.length) return none("idle", "Add MT5 symbols for the bot to trade");
  const active = enabled.results.map((r) => r.strategy_id).filter((s): s is AgentId => AGENTS.includes(s as AgentId));
  if (!active.length) return none("idle", "No candle-based agents enabled (order flow needs exchange depth and does not run on MT5)");
  const interval = settings?.interval ?? "5m", width = MT5_INTERVALS[interval] ?? 300_000;

  const signals: Array<Record<string, unknown>> = [], orders: Array<Record<string, unknown>> = [];
  for (const symbol of symbols) {
    try {
      const data = await bridgeRequest<Mt5Candles>(env, "GET", "/candles", { query: { symbol, interval, limit: "61" } });
      if (!data.timeCalibrated || data.tickAgeMs === null || data.tickAgeMs > 45_000) { orders.push({ symbol, status: "skipped", reason: "No fresh tick (market closed?)" }); continue; }
      const closed = data.candles.slice(0, -1); // the last candle is still forming
      const last = closed[closed.length - 1];
      if (!last || Date.now() - last.time > width * 3) { orders.push({ symbol, status: "skipped", reason: "Candle history is out of date" }); continue; }
      const prices = closed.map((c) => Math.round(c.close * 1e10));
      let best: ReturnType<typeof evaluateAgent> = null;
      for (const agent of active) {
        const s = evaluateAgent(agent, symbol, "BINANCE", prices);
        if (s && (!best || s.confidence > best.confidence)) best = s;
      }
      if (!best) continue;
      signals.push({ venue: "MT5", symbol, strategy: best.strategy, side: best.side, confidence: best.confidence });
      const clientOrderId = ("ag-" + Math.floor(last.time / 1000) + "-" + symbol.replace(/[^A-Za-z0-9_-]/g, "_")).slice(0, 64);
      const existing = await findOrder(env.DB, uid, clientOrderId);
      if (existing) { orders.push({ symbol, status: "already_processed", reason: existing.state }); continue; }
      const placed = await submitMt5Order(env, uid, { clientOrderId, symbol, side: best.side as "BUY" | "SELL", stopPrice: best.stopI / 1e10, takeProfitPrice: best.takeProfitI / 1e10 }, "AGENT");
      orders.push({ symbol, status: placed.order.state.toLowerCase(), strategy: best.strategy, side: best.side, volume: placed.order.volume });
    } catch (error) {
      orders.push({ symbol, status: "rejected", reason: error instanceof Error ? error.message : "Unknown error" });
    }
  }
  return { status: "evaluated", activeStrategies: active, interval, signals, orders, note: "MT5 broker demo account only. Signals use closed candles; every order passes the risk engine and carries a stop-loss." };
}

/** Scheduled entry point: runs only when the owner switched auto-trade on. */
export async function scheduledMt5(env: Mt5TradeEnv, uid: string | undefined) {
  if (!uid || !mt5Configured(env)) return null;
  const row = await env.DB.prepare("SELECT enabled FROM mt5_autotrade WHERE uid=?").bind(uid).first<{ enabled: number }>();
  return row?.enabled === 1 ? runMt5AgentCycle(env, uid) : null;
}
