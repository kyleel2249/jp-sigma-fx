// Owner-only /v1/mt5/* routes. Served by src/entry.ts so the existing worker (index.ts) is untouched.
import { createRemoteJWKSet, jwtVerify } from "jose";
import { isLiveOwner, type LiveExchangeEnv } from "./live-exchange.js";
import {
  Mt5Error, closePosition, getAccountInformation, getPositions, getSymbolPrice, getSymbolSpecification, getSymbols, getHistoricalCandles, getCurrentCandle, isValidMt5Symbol,
  makeMt5ClientId, mt5Configured, mt5MaxLots, mt5MaxSpreadBps, placeMarketOrder, spreadBps, validateProtection, validateVolume,
  defaultMt5Provider, normalizeMt5Provider, mt5ProviderEnv, mt5ProviderConfigured,
  type Mt5Env, type Mt5TradeOutcome,
} from "./mt5.js";

export interface Mt5RouteEnv extends Mt5Env, LiveExchangeEnv {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
}

interface OrderRow {
  id: string; uid: string; client_order_id: string; mt5_client_id: string; symbol: string; side: string;
  volume: number; stop_loss: number; take_profit: number | null; state: string;
  mt5_order_id: string | null; mt5_position_id: string | null; error_code: string | null;
  created_at: string; updated_at: string;
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const MAX_QUOTE_AGE_MS = 15_000;
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));

async function authenticate(request: Request, env: Mt5RouteEnv): Promise<string | Response> {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
  if (!env.FIREBASE_PROJECT_ID) return json({ error: "server_auth_not_configured" }, 503);
  try {
    const { payload } = await jwtVerify(header.slice(7), JWKS, {
      algorithms: ["RS256"],
      issuer: "https://securetoken.google.com/" + env.FIREBASE_PROJECT_ID,
      audience: env.FIREBASE_PROJECT_ID,
      clockTolerance: 5,
    });
    const uid = typeof payload.sub === "string" ? payload.sub : "";
    if (!uid || uid.length > 128 || typeof payload.iat !== "number" || typeof payload.auth_time !== "number" || payload.auth_time > Date.now() / 1000 + 60) {
      return json({ error: "invalid_token" }, 401);
    }
    return uid;
  } catch {
    return json({ error: "invalid_token" }, 401);
  }
}

async function audit(env: Mt5RouteEnv, uid: string, type: string, details: Record<string, unknown>) {
  await env.DB.prepare("INSERT INTO audit_events(uid,actor_uid,event_type,details_json) VALUES(?,?,?,?)")
    .bind(uid, uid, type, JSON.stringify(details)).run();
}

async function applyOutcome(env: Mt5RouteEnv, id: string, outcome: Mt5TradeOutcome) {
  if (outcome.outcome === "FILLED") {
    await env.DB.prepare("UPDATE mt5_orders SET state='FILLED',mt5_order_id=?,mt5_position_id=?,error_code=NULL,updated_at=" + NOW + " WHERE id=?")
      .bind(outcome.orderId, outcome.positionId, id).run();
  } else {
    await env.DB.prepare("UPDATE mt5_orders SET state=?,error_code=?,updated_at=" + NOW + " WHERE id=?")
      .bind(outcome.outcome, outcome.code, id).run();
  }
}

/** Tries to settle an UNKNOWN/SUBMITTING order by finding its clientId among live positions. */
async function reconcile(env: Mt5RouteEnv, row: OrderRow): Promise<OrderRow> {
  if (row.state !== "UNKNOWN" && row.state !== "SUBMITTING") return row;
  try {
    const match = (await getPositions(env)).find((p) => p.clientId === row.mt5_client_id);
    if (match) {
      await env.DB.prepare("UPDATE mt5_orders SET state='FILLED',mt5_position_id=?,error_code=NULL,updated_at=" + NOW + " WHERE id=? AND state IN ('UNKNOWN','SUBMITTING')")
        .bind(match.id, row.id).run();
      return { ...row, state: "FILLED", mt5_position_id: match.id, error_code: null };
    }
  } catch { /* leave as-is; caller reports the unresolved state */ }
  return row;
}

function fail(error: unknown): Response {
  if (error instanceof Mt5Error) return json({ error: error.code, reason: error.message }, error.status);
  return json({ error: "mt5_internal_error" }, 500);
}

export async function handleMt5(request: Request, env: Mt5RouteEnv, url: URL): Promise<Response> {
  const auth = await authenticate(request, env);
  if (auth instanceof Response) return auth;
  const uid = auth;
  if (!isLiveOwner(env, uid)) return json({ error: "live_owner_not_authorized" }, 403);
  const path = url.pathname;
  const provider = normalizeMt5Provider(url.searchParams.get("provider")) ?? defaultMt5Provider(env);
  const readEnv = mt5ProviderEnv(env, provider);
  const executionEnv = mt5ProviderEnv(env, defaultMt5Provider(env));
  try {
    if (path === "/v1/mt5/status" && request.method === "GET") {
      const configured = mt5Configured(readEnv);
      let account: Awaited<ReturnType<typeof getAccountInformation>> | null = null;
      let connectionError: string | null = null;
      if (configured) {
        try { account = await getAccountInformation(readEnv); }
        catch (error) { connectionError = error instanceof Mt5Error ? error.code : "MT5_CONNECTION_FAILED"; }
      }
      const unresolved = await env.DB.prepare("SELECT COUNT(*) AS n FROM mt5_orders WHERE uid=? AND state IN ('UNKNOWN','SUBMITTING')").bind(uid).first<{ n: number }>();
      return json({
        provider, configured, connected: account !== null, connectionError, account,
        providers: { METAAPI: mt5ProviderConfigured(env, "METAAPI"), SELF_HOSTED: mt5ProviderConfigured(env, "SELF_HOSTED") },
        executionEnabled: configured && account !== null && account.tradeAllowed && !account.investorMode,
        limits: { maxLots: mt5MaxLots(env), maxSpreadBps: mt5MaxSpreadBps(env), maxQuoteAgeMs: MAX_QUOTE_AGE_MS },
        unresolvedOrders: unresolved?.n ?? 0,
        note: "Orders execute on the MT5 account connected to the bridge (a demo account trades demo money; a real account trades real money). The app's risk gates still apply.",
      });
    }

    if (path === "/v1/mt5/quote" && request.method === "GET") {
      const symbol = url.searchParams.get("symbol") ?? "";
      if (!isValidMt5Symbol(symbol)) return json({ error: "invalid_symbol" }, 400);
      const price = await getSymbolPrice(readEnv, symbol);
      return json({ ...price, spreadBps: spreadBps(price.bid, price.ask), stale: price.ageMs === null || price.ageMs > MAX_QUOTE_AGE_MS });
    }

    if (path === "/v1/mt5/symbols" && request.method === "GET") {
      return json({ provider, symbols: await getSymbols(readEnv) });
    }

    if (path === "/v1/mt5/candles" && request.method === "GET") {
      const symbol = url.searchParams.get("symbol") ?? "";
      const timeframe = url.searchParams.get("timeframe") ?? "1m";
      const rawLimit = Number(url.searchParams.get("limit") ?? 100);
      if (!isValidMt5Symbol(symbol) || !Number.isFinite(rawLimit)) return json({ error: "invalid_candle_request" }, 400);
      const historical = await getHistoricalCandles(readEnv, symbol, timeframe, rawLimit);
      let current = null;
      try { current = await getCurrentCandle(readEnv, symbol, timeframe); }
      catch (error) { if (!historical.length) throw error; }
      const merged = new Map<string, typeof historical[number]>();
      for (const candle of historical) merged.set(candle.time, candle);
      if (current) merged.set(current.time, current);
      const candles = [...merged.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time)).slice(-Math.min(500, Math.max(2, Math.trunc(rawLimit))));
      return json({ provider, symbol, timeframe, candles, latestAt: candles.at(-1)?.time ?? null });
    }

    if (path === "/v1/mt5/positions" && request.method === "GET") {
      return json({ positions: await getPositions(executionEnv) });
    }

    if (path === "/v1/mt5/orders" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM mt5_orders WHERE uid=? ORDER BY created_at DESC LIMIT 50").bind(uid).all<OrderRow>();
      return json({ orders: rows.results });
    }

    if (path === "/v1/mt5/orders" && request.method === "POST") return await placeOrder(request, executionEnv, uid);

    const closeMatch = /^\/v1\/mt5\/positions\/(\d{1,20})\/close$/.exec(path);
    if (closeMatch && request.method === "POST") {
      const positionId = closeMatch[1]!;
      const outcome = await closePosition(executionEnv, positionId);
      await audit(env, uid, "MT5_POSITION_CLOSE", { positionId, outcome: outcome.outcome, code: outcome.code });
      if (outcome.outcome === "FILLED") {
        await env.DB.prepare("UPDATE mt5_orders SET state='CLOSED',updated_at=" + NOW + " WHERE uid=? AND mt5_position_id=? AND state='FILLED'").bind(uid, positionId).run();
        return json({ closed: true, positionId });
      }
      if (outcome.outcome === "UNKNOWN") return json({ closed: null, error: "MT5_RESULT_UNKNOWN", reason: "The close result is uncertain. Check GET /v1/mt5/positions before retrying." }, 202);
      return json({ closed: false, error: outcome.code, reason: outcome.message }, 422);
    }

    const resolveMatch = /^\/v1\/mt5\/orders\/([0-9a-f-]{36})\/resolve$/i.exec(path);
    if (resolveMatch && request.method === "POST") {
      let body: { resolution?: unknown; confirm?: unknown };
      try { body = await request.json() as typeof body; } catch { return json({ error: "invalid_json" }, 400); }
      if (body.confirm !== true || (body.resolution !== "NOT_EXECUTED" && body.resolution !== "EXECUTED")) {
        return json({ error: "invalid_resolution", reason: "Send {resolution:'EXECUTED'|'NOT_EXECUTED', confirm:true} after checking the MT5 terminal." }, 400);
      }
      const state = body.resolution === "EXECUTED" ? "FILLED" : "REJECTED";
      const code = body.resolution === "EXECUTED" ? "MANUAL_EXECUTED" : "MANUAL_NOT_EXECUTED";
      const done = await env.DB.prepare("UPDATE mt5_orders SET state=?,error_code=?,updated_at=" + NOW + " WHERE id=? AND uid=? AND state='UNKNOWN'")
        .bind(state, code, resolveMatch[1], uid).run();
      if (!done.meta.changes) return json({ error: "order_not_unresolved" }, 404);
      await audit(env, uid, "MT5_ORDER_MANUALLY_RESOLVED", { orderId: resolveMatch[1], resolution: body.resolution });
      return json({ resolved: true, state });
    }

    return json({ error: "not_found" }, 404);
  } catch (error) {
    return fail(error);
  }
}

async function placeOrder(request: Request, env: Mt5RouteEnv, uid: string): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "invalid_json" }, 400); }
  const clientOrderId = typeof body.clientOrderId === "string" ? body.clientOrderId : "";
  const symbol = body.symbol;
  const side = body.side === "BUY" || body.side === "SELL" ? body.side : null;
  const volume = Number(body.volume);
  const stopLoss = Number(body.stopLoss);
  const takeProfit = body.takeProfit === undefined || body.takeProfit === null ? null : Number(body.takeProfit);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientOrderId) || !isValidMt5Symbol(symbol) || !side) return json({ error: "invalid_order_request" }, 400);
  if (!Number.isFinite(volume) || !Number.isFinite(stopLoss) || (takeProfit !== null && !Number.isFinite(takeProfit))) return json({ error: "invalid_order_request" }, 400);
  const mt5ClientId = makeMt5ClientId(clientOrderId);

  // Idempotency: the same clientOrderId never produces a second broker order.
  const existing = await env.DB.prepare("SELECT * FROM mt5_orders WHERE uid=? AND client_order_id=?").bind(uid, clientOrderId).first<OrderRow>();
  if (existing) {
    const same = existing.symbol === symbol && existing.side === side && existing.volume === volume &&
      existing.stop_loss === stopLoss && (existing.take_profit ?? null) === takeProfit;
    if (!same) return json({ error: "CLIENT_ORDER_ID_REUSED", reason: "Use a new clientOrderId when any order parameter changes." }, 409);
    const settled = await reconcile(env, existing);
    return json({ order: settled, idempotent: true }, settled.state === "UNKNOWN" || settled.state === "SUBMITTING" ? 202 : 200);
  }

  const [controls, limits, unresolved, recent] = await Promise.all([
    env.DB.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
    env.DB.prepare("SELECT max_risk_per_trade_bps,max_open_positions FROM risk_limits WHERE uid=?").bind(uid).first<{ max_risk_per_trade_bps: number; max_open_positions: number }>(),
    env.DB.prepare("SELECT id FROM mt5_orders WHERE uid=? AND state IN ('UNKNOWN','SUBMITTING') LIMIT 1").bind(uid).first<{ id: string }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM mt5_orders WHERE uid=? AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')").bind(uid).first<{ n: number }>(),
  ]);
  if (!controls || controls.emergency_stop === 1) return json({ error: "EMERGENCY_STOP", reason: "The emergency stop is active." }, 423);
  if (controls.enabled !== 1) return json({ error: "TRADING_DISABLED", reason: "Global trading is deactivated." }, 423);
  if (!limits) return json({ error: "RISK_LIMITS_UNAVAILABLE" }, 422);
  if (unresolved) return json({ error: "UNRESOLVED_MT5_ORDER", orderId: unresolved.id, reason: "An earlier order has an uncertain result. Reconcile it (GET /v1/mt5/orders, then POST /v1/mt5/orders/{id}/resolve) before placing another." }, 409);
  if ((recent?.n ?? 0) >= 60) return json({ error: "MT5_ORDER_RATE_LIMITED", limit: 60 }, 429);

  const [account, spec, price, positions] = await Promise.all([
    getAccountInformation(env), getSymbolSpecification(env, symbol), getSymbolPrice(env, symbol), getPositions(env),
  ]);
  if (!account.tradeAllowed || account.investorMode) return json({ error: "MT5_TRADING_NOT_ALLOWED", reason: "The MT5 account does not permit trading (investor/read-only mode or trading disabled)." }, 403);
  if (price.ageMs === null || price.ageMs < -5_000 || price.ageMs > MAX_QUOTE_AGE_MS) return json({ error: "STALE_MARKET_DATA", ageMs: price.ageMs, reason: "The quote is stale (market closed or feed delayed)." }, 422);
  const spread = spreadBps(price.bid, price.ask);
  if (spread > mt5MaxSpreadBps(env)) return json({ error: "SPREAD_TOO_WIDE", spreadBps: spread, maxSpreadBps: mt5MaxSpreadBps(env) }, 422);
  if (positions.length >= limits.max_open_positions) return json({ error: "MAX_OPEN_POSITIONS", limit: limits.max_open_positions, open: positions.length }, 422);
  const volumeCheck = validateVolume(volume, spec, mt5MaxLots(env));
  if (!volumeCheck.ok) return json({ error: volumeCheck.code, reason: volumeCheck.reason }, 422);
  const entry = side === "BUY" ? price.ask : price.bid;
  const protection = validateProtection(side, entry, stopLoss, takeProfit);
  if (!protection.ok) return json({ error: protection.code, reason: protection.reason }, 422);

  // Risk-per-trade is enforced when the symbol's profit currency equals the account currency (loss maths is then exact).
  // Otherwise a currency conversion is needed that this release does not guess; the lot cap still applies.
  let riskVerified = false;
  let estimatedRisk: number | null = null;
  if (spec.contractSize && spec.profitCurrency && account.currency && spec.profitCurrency.toUpperCase() === account.currency.toUpperCase()) {
    estimatedRisk = Math.abs(entry - stopLoss) * spec.contractSize * volumeCheck.volume;
    const budget = (account.equity * limits.max_risk_per_trade_bps) / 10_000;
    if (estimatedRisk > budget) return json({ error: "RISK_PER_TRADE_EXCEEDED", estimatedRisk, riskBudget: budget, currency: account.currency }, 422);
    riskVerified = true;
  }

  const id = crypto.randomUUID();
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO mt5_orders(id,uid,client_order_id,mt5_client_id,symbol,side,volume,stop_loss,take_profit,state) VALUES(?,?,?,?,?,?,?,?,?,'SUBMITTING')",
  ).bind(id, uid, clientOrderId, mt5ClientId, symbol, side, volumeCheck.volume, stopLoss, takeProfit).run();
  if (!inserted.meta.changes) return json({ error: "ORDER_IN_PROGRESS" }, 409);

  const outcome = await placeMarketOrder(env, { symbol, side, volume: volumeCheck.volume, stopLoss, takeProfit, clientId: mt5ClientId });
  await applyOutcome(env, id, outcome);
  await audit(env, uid, "MT5_ORDER_SUBMITTED", { id, symbol, side, volume: volumeCheck.volume, outcome: outcome.outcome, code: outcome.code, riskVerified, server: account.server });
  const order = await env.DB.prepare("SELECT * FROM mt5_orders WHERE id=?").bind(id).first<OrderRow>();
  if (outcome.outcome === "FILLED") return json({ order, riskVerified, estimatedRisk, referencePrice: entry }, 201);
  if (outcome.outcome === "UNKNOWN") {
    return json({ order, error: "MT5_RESULT_UNKNOWN", reason: "The broker result is uncertain. The order was NOT retried. Check the MT5 terminal; new orders are blocked until it is resolved." }, 202);
  }
  return json({ order, error: outcome.code, reason: outcome.message }, 422);
}
