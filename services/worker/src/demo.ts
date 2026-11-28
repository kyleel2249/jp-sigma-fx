import { evaluateRisk, MONEY_SCALE } from "./risk.js";

interface DemoOrderInput {
  clientOrderId: string;
  symbol: string;
  side: "BUY" | "SELL";
  quantityI: number;
  stopPriceI: number;
  takeProfitI: number | null;
  venue: string;
}

export class DemoOrderError extends Error {
  constructor(public code: string, message: string, public status = 422) {
    super(message);
  }
}

function safeInteger(value: bigint, field: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new DemoOrderError("VALUE_OUT_OF_RANGE", `${field} exceeds the supported precision`, 400);
  return n;
}

function ceilDiv(value: bigint, divisor: bigint): bigint {
  return (value + divisor - 1n) / divisor;
}

export function parseScaled(value: unknown, field: string): number {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new DemoOrderError("INVALID_ORDER_REQUEST", `${field} must be a decimal number`, 400);
  }
  if (typeof value === "number" && (!Number.isFinite(value) || value <= 0)) {
    throw new DemoOrderError("INVALID_ORDER_REQUEST", `${field} must be positive`, 400);
  }
  const raw = String(value);
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,10}))?$/.exec(raw);
  if (!match) throw new DemoOrderError("INVALID_ORDER_REQUEST", `${field} must have at most 10 decimal places`, 400);
  const fraction = (match[2] ?? "").padEnd(10, "0");
  const scaled = BigInt(match[1]!) * MONEY_SCALE + BigInt(fraction || "0");
  if (scaled <= 0n) throw new DemoOrderError("INVALID_ORDER_REQUEST", `${field} must be positive`, 400);
  return safeInteger(scaled, field);
}

export async function submitDemoOrder(db: D1Database, uid: string, input: DemoOrderInput) {
  const prior = await db.prepare(
    "SELECT * FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO'",
  ).bind(uid, input.clientOrderId).first();
  if (prior) return { order: prior, idempotent: true, monetaryScale: Number(MONEY_SCALE) };

  const [controls, account, limits, tick, openPositions] = await Promise.all([
    db.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
    db.prepare("SELECT mode,demo_balance_i,demo_equity_i,daily_realized_pnl_i,daily_pnl_date,peak_equity_i FROM account_state WHERE uid=?").bind(uid).first<{
      mode: string; demo_balance_i: number; demo_equity_i: number; daily_realized_pnl_i: number; daily_pnl_date: string; peak_equity_i: number;
    }>(),
    db.prepare("SELECT max_daily_loss_bps,max_drawdown_bps,max_open_positions,max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<{
      max_daily_loss_bps: number; max_drawdown_bps: number; max_open_positions: number; max_risk_per_trade_bps: number; max_notional_exposure_bps: number;
    }>(),
    db.prepare("SELECT price_i,bid_i,ask_i,event_time FROM market_ticks WHERE symbol=? ORDER BY event_time DESC,id DESC LIMIT 1").bind(input.symbol).first<{
      price_i: number; bid_i: number | null; ask_i: number | null; event_time: string;
    }>(),
    db.prepare("SELECT symbol,entry_price_i,quantity_i FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN'").bind(uid).all<{
      symbol: string; entry_price_i: number; quantity_i: number;
    }>(),
  ]);

  if (!controls || !account || !limits) throw new DemoOrderError("ACCOUNT_NOT_INITIALIZED", "Account controls are unavailable", 409);
  if (account.mode !== "DEMO") throw new DemoOrderError("LIVE_LOCKED", "Only demo execution is supported", 403);
  if (!controls.enabled) throw new DemoOrderError("TRADING_DISABLED", "Global trading is deactivated", 423);
  if (controls.emergency_stop) throw new DemoOrderError("EMERGENCY_STOP", "Emergency stop is active", 423);
  if (!tick) throw new DemoOrderError("NO_MARKET_DATA", "No market price is available for this symbol", 422);

  const eventMs = Date.parse(tick.event_time);
  const dataAgeMs = Date.now() - eventMs;
  if (!Number.isFinite(eventMs) || dataAgeMs < 0 || dataAgeMs > 15_000) {
    throw new DemoOrderError("STALE_MARKET_DATA", "Latest market data is stale or has an invalid event time", 422);
  }
  if ((tick.bid_i !== null && tick.bid_i <= 0) || (tick.ask_i !== null && tick.ask_i <= 0) ||
      (tick.bid_i !== null && tick.ask_i !== null && tick.ask_i < tick.bid_i)) {
    throw new DemoOrderError("INVALID_MARKET_DATA", "Bid/ask quote is invalid", 422);
  }

  const price = BigInt(tick.price_i);
  const spreadFromBook = tick.ask_i !== null && tick.bid_i !== null ? BigInt(tick.ask_i - tick.bid_i) : 0n;
  const minimumSpread = ceilDiv(price, 10_000n);
  const spread = spreadFromBook > minimumSpread ? spreadFromBook : minimumSpread;
  const slippage = ceilDiv(price * 15n, 100_000n);
  const halfSpread = spread / 2n;
  const direction = input.side === "BUY" ? 1n : -1n;
  const fill = price + direction * (halfSpread + slippage);
  if (fill <= 0n) throw new DemoOrderError("INVALID_FILL_PRICE", "Simulated fill price is invalid", 422);

  if ((input.side === "BUY" && BigInt(input.stopPriceI) >= price) ||
      (input.side === "SELL" && BigInt(input.stopPriceI) <= price)) {
    throw new DemoOrderError("INVALID_STOP_SIDE", "Stop loss is on the wrong side of the market", 400);
  }
  if (input.takeProfitI !== null &&
      ((input.side === "BUY" && BigInt(input.takeProfitI) <= price) ||
       (input.side === "SELL" && BigInt(input.takeProfitI) >= price))) {
    throw new DemoOrderError("INVALID_TAKE_PROFIT", "Take profit is on the wrong side of the market", 400);
  }

  if (openPositions.results.some((position) => position.symbol === input.symbol)) {
    throw new DemoOrderError("POSITION_ALREADY_OPEN", "An open demo position already exists for this symbol", 409);
  }
  const openCount = openPositions.results.length;
  const exposureI = openPositions.results.reduce(
    (sum, position) => sum + ceilDiv(BigInt(position.entry_price_i) * BigInt(position.quantity_i), MONEY_SCALE),
    0n,
  );
  const exposure = safeInteger(exposureI, "current exposure");
  const risk = evaluateRisk({
    equityI: account.demo_equity_i,
    dailyRealizedPnlI: account.daily_realized_pnl_i,
    peakEquityI: account.peak_equity_i,
    openPositions: openCount,
    maxDailyLossBps: limits.max_daily_loss_bps,
    maxDrawdownBps: limits.max_drawdown_bps,
    maxOpenPositions: limits.max_open_positions,
    maxRiskPerTradeBps: limits.max_risk_per_trade_bps,
    maxNotionalExposureBps: limits.max_notional_exposure_bps,
    currentExposureI: exposure,
    quantityI: input.quantityI,
    entryPriceI: safeInteger(fill, "fill price"),
    stopPriceI: input.stopPriceI,
    dataAgeMs,
    maxDataAgeMs: 15_000,
    globalEnabled: controls.enabled === 1,
    emergencyStop: controls.emergency_stop === 1,
    liveUnlocked: false,
    mode: "DEMO",
  });
  if (!risk.approved) throw new DemoOrderError(risk.code, risk.reason);

  const feeI = ceilDiv(fill * BigInt(input.quantityI) * 4n, MONEY_SCALE * 10_000n);
  const fee = safeInteger(feeI, "fee");
  const equity = BigInt(account.demo_equity_i);
  const projectedDailyPnl = BigInt(account.daily_realized_pnl_i) - feeI;
  const projectedEquity = equity - feeI;
  if (BigInt(account.demo_balance_i) < feeI) {
    throw new DemoOrderError("INSUFFICIENT_DEMO_BALANCE", "Demo balance cannot cover the simulated fee", 422);
  }
  if (projectedDailyPnl <= -(equity * BigInt(limits.max_daily_loss_bps) / 10_000n)) {
    throw new DemoOrderError("DAILY_LOSS_LIMIT", "The simulated fee would breach the daily loss limit", 422);
  }
  if ((BigInt(account.peak_equity_i) - projectedEquity) * 10_000n >= BigInt(account.peak_equity_i) * BigInt(limits.max_drawdown_bps)) {
    throw new DemoOrderError("DRAWDOWN_LIMIT", "The simulated fee would breach the drawdown limit", 422);
  }
  if ((BigInt(risk.riskAmountI) + feeI) * 10_000n > equity * BigInt(limits.max_risk_per_trade_bps)) {
    throw new DemoOrderError("TRADE_RISK_LIMIT", "Trade risk including fees exceeds the per-trade limit", 422);
  }
  const fillI = safeInteger(fill, "fill price");
  const slippageI = safeInteger(slippage, "slippage");
  const orderId = crypto.randomUUID();
  const positionId = crypto.randomUUID();

  const statements = await db.batch([
    db.prepare(
      "UPDATE account_state SET demo_balance_i=demo_balance_i-?,demo_equity_i=demo_equity_i-?,daily_realized_pnl_i=daily_realized_pnl_i-?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND mode='DEMO' AND demo_balance_i=? AND demo_equity_i=? AND daily_realized_pnl_i=? AND peak_equity_i=? AND daily_pnl_date=date('now') AND EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND enabled=1 AND emergency_stop=0) AND EXISTS(SELECT 1 FROM risk_limits WHERE uid=? AND max_daily_loss_bps=? AND max_drawdown_bps=? AND max_open_positions=? AND max_risk_per_trade_bps=? AND max_notional_exposure_bps=?) AND (SELECT COUNT(*) FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN')=? AND NOT EXISTS(SELECT 1 FROM positions WHERE uid=? AND mode='DEMO' AND symbol=? AND status='OPEN') AND NOT EXISTS(SELECT 1 FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO')",
    ).bind(
      fee, fee, fee, uid, account.demo_balance_i, account.demo_equity_i, account.daily_realized_pnl_i, account.peak_equity_i,
      uid, uid, limits.max_daily_loss_bps, limits.max_drawdown_bps, limits.max_open_positions,
      limits.max_risk_per_trade_bps, limits.max_notional_exposure_bps, uid, openCount,
      uid, input.symbol, uid, input.clientOrderId,
    ),
    db.prepare(
      "INSERT INTO orders(id,uid,client_order_id,mode,venue,symbol,side,quantity_i,status,requested_price_i,fill_price_i,fee_i,slippage_i) SELECT ?,?,?, 'DEMO',?,?,?,?,'FILLED',?,?,?,? WHERE changes()>0 RETURNING *",
    ).bind(orderId, uid, input.clientOrderId, input.venue, input.symbol, input.side, input.quantityI, tick.price_i, fillI, fee, slippageI),
    db.prepare(
      "INSERT INTO positions(id,uid,mode,venue,symbol,side,quantity_i,entry_price_i,stop_price_i,take_profit_i) SELECT ?,?, 'DEMO',?,?,?,?,?,?,? WHERE changes()>0",
    ).bind(positionId, uid, input.venue, input.symbol, input.side, input.quantityI, fillI, input.stopPriceI, input.takeProfitI),
    db.prepare(
      "INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount_i,metadata_json) SELECT ?, 'DEMO',?,'TRADE_FEE',?,? WHERE changes()>0",
    ).bind(uid, orderId, -fee, JSON.stringify({ spreadI: spread.toString(), slippageI: slippage.toString(), fillModel: "d1-demo-v1" })),
    db.prepare(
      "INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount_i,metadata_json) SELECT ?, 'DEMO',?,'POSITION_OPENED',0,? WHERE changes()>0",
    ).bind(uid, orderId, JSON.stringify({ symbol: input.symbol, side: input.side, quantityI: input.quantityI, fillPriceI: fillI })),
    db.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,'DEMO_ORDER_FILLED',? WHERE changes()>0",
    ).bind(uid, uid, JSON.stringify({ orderId, clientOrderId: input.clientOrderId, symbol: input.symbol, side: input.side, quantityI: input.quantityI, fillPriceI: fillI, feeI: fee })),
  ]);

  const order = statements[1]?.results?.[0] as Record<string, unknown> | undefined;
  if (!order) {
    const duplicate = await db.prepare("SELECT * FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO'")
      .bind(uid, input.clientOrderId).first();
    if (duplicate) return { order: duplicate, idempotent: true, monetaryScale: Number(MONEY_SCALE) };
    throw new DemoOrderError("ACCOUNT_CHANGED_RETRY", "Account or controls changed while validating the order; retry with the same clientOrderId", 409);
  }
  return {
    order,
    idempotent: false,
    simulation: { spreadI: spread.toString(), slippageI: slippage.toString(), feeI: fee, fillPriceI: fillI },
    risk: { riskAmountI: risk.riskAmountI, riskPctBps: risk.riskPctBps },
    monetaryScale: Number(MONEY_SCALE),
  };
}
