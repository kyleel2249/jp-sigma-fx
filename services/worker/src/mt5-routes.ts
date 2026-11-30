// /v1/mt5/* — owner-only: the bridge exposes the owner's personal broker account.
import { isLiveOwner, type LiveExchangeEnv } from "./live-exchange.js";
import { bridgeRequest, Mt5Error, mt5Configured, type Mt5Account, type Mt5Candles, type Mt5Position } from "./mt5-client.js";
import { MAX_AUTOTRADE_SYMBOLS, MT5_INTERVALS, MT5_SYMBOL_RE, previewMt5Order, reconcileMt5Order, runMt5AgentCycle, submitMt5Order, type Mt5OrderRow, type Mt5TradeEnv } from "./mt5-trading.js";

type Env = Mt5TradeEnv & LiveExchangeEnv;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const bad = (error: string, reason?: string, status = 400) => json({ error, ...(reason ? { reason } : {}) }, status);
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch { return null; }
}
const price = (value: unknown): number | null => {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d{1,12}(\.\d{1,10})?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};
function orderInput(body: Record<string, unknown>) {
  const symbol = typeof body.symbol === "string" ? body.symbol : "";
  const side = body.side === "BUY" || body.side === "SELL" ? body.side : null;
  const stopPrice = price(body.stopPrice), takeProfitPrice = price(body.takeProfitPrice);
  const volume = body.volume === undefined || body.volume === null || body.volume === "" ? undefined : price(body.volume);
  if (!MT5_SYMBOL_RE.test(symbol) || !side || stopPrice === null || takeProfitPrice === null || volume === null) return null;
  return { symbol, side: side as "BUY" | "SELL", stopPrice, takeProfitPrice, ...(volume !== undefined ? { volume } : {}) };
}
const present = (row: Mt5OrderRow) => ({
  clientOrderId: row.client_order_id, symbol: row.symbol, side: row.side, volume: row.volume, stopPrice: row.stop_price,
  takeProfitPrice: row.take_profit, state: row.state, source: row.source, createdAt: row.created_at, result: JSON.parse(row.result_json || "{}"),
});

export async function handleMt5(request: Request, env: Env, uid: string): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const owner = isLiveOwner(env, uid);
  if (!owner) return path === "/v1/mt5/status" && method === "GET" ? json({ ownerAllowed: false, configured: false, connected: false }) : bad("owner_required", "MT5 is available to the account owner only.", 403);
  try {
    if (path === "/v1/mt5/candles" && method === "GET") {
      const symbol = url.searchParams.get("symbol") ?? "", interval = url.searchParams.get("interval") ?? "1m";
      if (!MT5_SYMBOL_RE.test(symbol) || !(interval in MT5_INTERVALS)) return bad("invalid_candle_request");
      const limit = Math.max(2, Math.min(100, Math.floor(Number(url.searchParams.get("limit") ?? 100)) || 100));
      const data = await bridgeRequest<Mt5Candles>(env, "GET", "/candles", { query: { symbol, interval, limit: String(limit) } });
      return json({ venue: "MT5", ...data, source: "MT5_TERMINAL", fetchedAt: new Date().toISOString() });
    }
    if (path === "/v1/mt5/status" && method === "GET") {
      const configured = mt5Configured(env);
      if (!configured) return json({ ownerAllowed: true, configured, connected: false, reason: "Save MT5_BRIDGE_URL and MT5_BRIDGE_SECRET in the Safety tab." });
      try {
        const account = await bridgeRequest<Mt5Account>(env, "GET", "/account");
        return json({ ownerAllowed: true, configured, connected: true, account, ordersAllowed: account.demo && account.algoTradingEnabled && account.tradingAllowed });
      } catch (error) {
        if (!(error instanceof Mt5Error)) throw error;
        return json({ ownerAllowed: true, configured, connected: false, error: error.code, reason: error.message });
      }
    }
    if (path === "/v1/mt5/symbols" && method === "GET") {
      return json(await bridgeRequest(env, "GET", "/symbols", { query: { search: (url.searchParams.get("search") ?? "").slice(0, 32), limit: "40" } }));
    }
    if (path === "/v1/mt5/positions" && method === "GET") {
      return json(await bridgeRequest<{ positions: Mt5Position[] }>(env, "GET", "/positions"));
    }
    if (path === "/v1/mt5/orders" && method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM mt5_orders WHERE uid=? ORDER BY created_at DESC LIMIT 30").bind(uid).all<Mt5OrderRow>();
      return json({ orders: rows.results.map(present) });
    }
    if (path === "/v1/mt5/orders/preview" && method === "POST") {
      const body = await readBody(request), input = body && orderInput(body);
      if (!input) return bad("invalid_mt5_order", "Symbol, side, stop-loss and take-profit are required.");
      return json(await previewMt5Order(env, uid, input));
    }
    if (path === "/v1/mt5/orders" && method === "POST") {
      const body = await readBody(request), input = body && orderInput(body);
      if (!body || !input || typeof body.clientOrderId !== "string" || !CLIENT_ID.test(body.clientOrderId)) return bad("invalid_mt5_order", "clientOrderId, symbol, side, stop-loss and take-profit are required.");
      const done = await submitMt5Order(env, uid, { ...input, clientOrderId: body.clientOrderId }, "MANUAL");
      return json({ order: present(done.order), idempotent: done.idempotent });
    }
    const reconcile = /^\/v1\/mt5\/orders\/([A-Za-z0-9_-]{8,64})\/reconcile$/.exec(path);
    if (reconcile && method === "POST") {
      const body = await readBody(request) ?? {};
      const row = await env.DB.prepare("SELECT * FROM mt5_orders WHERE uid=? AND client_order_id=?").bind(uid, reconcile[1]).first<Mt5OrderRow>();
      if (!row) return bad("order_not_found", undefined, 404);
      return json({ order: present(await reconcileMt5Order(env, uid, row, body.confirmation)) });
    }
    // Closing and tightening reduce risk, so they stay available during an emergency stop.
    const position = /^\/v1\/mt5\/positions\/(\d{1,20})\/(close|levels)$/.exec(path);
    if (position && ((position[2] === "close" && method === "POST") || (position[2] === "levels" && method === "PATCH"))) {
      const ticket = position[1]!, changes: Record<string, unknown> = { ticket };
      if (position[2] === "levels") {
        const body = await readBody(request);
        if (!body) return bad("invalid_json");
        if (body.stopPrice !== undefined) { const v = price(body.stopPrice); if (v === null) return bad("invalid_levels"); changes.stopLoss = v; }
        if (body.takeProfitPrice !== undefined) {
          const v = body.takeProfitPrice === null ? null : price(body.takeProfitPrice);
          if (v === null && body.takeProfitPrice !== null) return bad("invalid_levels");
          changes.takeProfit = v;
        }
        if (Object.keys(changes).length === 1) return bad("no_changes");
      }
      const result = await bridgeRequest<{ state: string; reason?: string }>(env, "POST", position[2] === "close" ? "/positions/close" : "/positions/modify", { body: changes, timeoutMs: 15_000 });
      await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)")
        .bind(uid, uid, position[2] === "close" ? "MT5_POSITION_CLOSE" : "MT5_POSITION_LEVELS", JSON.stringify({ ...changes, state: result.state })).run();
      if (result.state !== "FILLED") return json({ error: "MT5_" + result.state, reason: result.state === "UNKNOWN" ? "The result is uncertain. Check MetaTrader 5 before retrying." : result.reason ?? "The broker rejected the change." }, 409);
      return json(result);
    }
    if (path === "/v1/mt5/autotrade" && method === "GET") {
      const row = await env.DB.prepare("SELECT enabled,symbols,interval FROM mt5_autotrade WHERE uid=?").bind(uid).first<{ enabled: number; symbols: string; interval: string }>();
      return json({ enabled: row?.enabled === 1, symbols: row?.symbols ? row.symbols.split(",") : [], interval: row?.interval ?? "5m", maxSymbols: MAX_AUTOTRADE_SYMBOLS });
    }
    if (path === "/v1/mt5/autotrade" && method === "PUT") {
      const body = await readBody(request);
      const symbols = body?.symbols;
      if (!body || typeof body.enabled !== "boolean" || !Array.isArray(symbols) || symbols.length > MAX_AUTOTRADE_SYMBOLS ||
          !symbols.every((s) => typeof s === "string" && MT5_SYMBOL_RE.test(s)) || typeof body.interval !== "string" || !(body.interval in MT5_INTERVALS) ||
          (body.enabled && symbols.length === 0)) return bad("invalid_autotrade_settings", "Choose 1-" + MAX_AUTOTRADE_SYMBOLS + " symbols and a timeframe.");
      const unique = [...new Set(symbols as string[])];
      await env.DB.prepare("INSERT INTO mt5_autotrade(uid,enabled,symbols,interval) VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET enabled=excluded.enabled,symbols=excluded.symbols,interval=excluded.interval,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
        .bind(uid, body.enabled ? 1 : 0, unique.join(","), body.interval).run();
      await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)").bind(uid, uid, "MT5_AUTOTRADE_UPDATED", JSON.stringify({ enabled: body.enabled, symbols: unique, interval: body.interval })).run();
      return json({ enabled: body.enabled, symbols: unique, interval: body.interval, maxSymbols: MAX_AUTOTRADE_SYMBOLS });
    }
    if (path === "/v1/mt5/agents/cycle" && method === "POST") return json(await runMt5AgentCycle(env, uid));
    return bad("not_found", undefined, 404);
  } catch (error) {
    if (error instanceof Mt5Error) return bad(error.code, error.message, error.status);
    throw error;
  }
}
