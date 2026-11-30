import { consecutiveLosses, evaluateRisk, LOSS_STREAK_LIMIT, MAX_SPREAD_BPS, MONEY_SCALE, spreadBps } from "./risk.js";

interface DemoOrderInput {
  clientOrderId: string;
  symbol: string;
  side: "BUY" | "SELL";
  quantityI: number;
  maxNotionalI?: number;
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

export interface DryRunResult { dryRun: true; approved: true; fillI: number; feeI: number; riskAmountI: number; spreadBps: number; monetaryScale: number }

/** Runs the complete risk and validation pipeline WITHOUT writing anything. Throws the same DemoOrderError a real order would. */
export function previewDemoOrder(db: D1Database, uid: string, input: DemoOrderInput): Promise<DryRunResult> {
  return submitDemoOrderCore(db, uid, input, true) as unknown as Promise<DryRunResult>;
}
export function submitDemoOrder(db: D1Database, uid: string, input: DemoOrderInput) {
  return submitDemoOrderCore(db, uid, input, false) as Promise<Exclude<Awaited<ReturnType<typeof submitDemoOrderCore>>, DryRunResult>>;
}

async function submitDemoOrderCore(db: D1Database, uid: string, input: DemoOrderInput, dryRun: boolean) {
  const prior = await db.prepare(
    "SELECT * FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO'",
  ).bind(uid, input.clientOrderId).first();
  if (prior && !dryRun) return { order: prior, idempotent: true, monetaryScale: Number(MONEY_SCALE) };

  const [controls, account, limits, tick, openPositions, recentCloses] = await Promise.all([
    db.prepare("SELECT enabled,emergency_stop FROM global_controls WHERE uid=?").bind(uid).first<{ enabled: number; emergency_stop: number }>(),
    db.prepare("SELECT mode,demo_balance_i,demo_equity_i,daily_realized_pnl_i,daily_pnl_date,peak_equity_i FROM account_state WHERE uid=?").bind(uid).first<{
      mode: string; demo_balance_i: number; demo_equity_i: number; daily_realized_pnl_i: number; daily_pnl_date: string; peak_equity_i: number;
    }>(),
    db.prepare("SELECT max_daily_loss_bps,max_drawdown_bps,max_open_positions,max_risk_per_trade_bps,max_notional_exposure_bps FROM risk_limits WHERE uid=?").bind(uid).first<{
      max_daily_loss_bps: number; max_drawdown_bps: number; max_open_positions: number; max_risk_per_trade_bps: number; max_notional_exposure_bps: number;
    }>(),
    db.prepare("SELECT price_i,bid_i,ask_i,event_time FROM market_ticks WHERE provider=? AND symbol=? ORDER BY event_time DESC,id DESC LIMIT 1").bind(input.venue, input.symbol).first<{
      price_i: number; bid_i: number | null; ask_i: number | null; event_time: string;
    }>(),
    db.prepare("SELECT venue,symbol,entry_price_i,quantity_i FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN'").bind(uid).all<{
      venue: string; symbol: string; entry_price_i: number; quantity_i: number;
    }>(),
    db.prepare("SELECT realized_pnl_i,filled_at FROM orders WHERE uid=? AND mode='DEMO' AND status='FILLED' AND client_order_id LIKE 'close-%' ORDER BY filled_at DESC LIMIT 10")
      .bind(uid).all<{ realized_pnl_i: number; filled_at: string | null }>(),
  ]);

  if (!controls || !account || !limits) throw new DemoOrderError("ACCOUNT_NOT_INITIALIZED", "Account controls are unavailable", 409);
  if (account.mode !== "DEMO") throw new DemoOrderError("LIVE_LOCKED", "Only demo execution is supported", 403);
  if (!controls.enabled) throw new DemoOrderError("TRADING_DISABLED", "Global trading is deactivated", 423);
  if (controls.emergency_stop) throw new DemoOrderError("EMERGENCY_STOP", "Emergency stop is active", 423);
  if (!tick) throw new DemoOrderError("NO_MARKET_DATA", "No market price is available for this symbol", 422);

  const eventMs = Date.parse(tick.event_time);
  const dataAgeMs = Date.now() - eventMs;
  if (!Number.isFinite(eventMs) || dataAgeMs < 0 || dataAgeMs > 45_000) {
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

  if (openPositions.results.some((position) => position.symbol === input.symbol && position.venue === input.venue)) {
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
    maxTradeNotionalI: input.maxNotionalI,
    maxNotionalExposureBps: limits.max_notional_exposure_bps,
    currentExposureI: exposure,
    quantityI: input.quantityI,
    entryPriceI: safeInteger(fill, "fill price"),
    stopPriceI: input.stopPriceI,
    dataAgeMs,
    maxDataAgeMs: 45_000,
    globalEnabled: controls.enabled === 1,
    emergencyStop: controls.emergency_stop === 1,
    liveUnlocked: false,
    mode: "DEMO",
    spreadBps: spreadBps(tick.bid_i, tick.ask_i),
    maxSpreadBps: MAX_SPREAD_BPS,
    consecutiveLosses: consecutiveLosses(recentCloses.results ?? [], Date.now()),
    maxConsecutiveLosses: LOSS_STREAK_LIMIT,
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
  if (dryRun) return { dryRun: true as const, approved: true as const, fillI, feeI: fee, riskAmountI: risk.riskAmountI, spreadBps: spreadBps(tick.bid_i, tick.ask_i), monetaryScale: Number(MONEY_SCALE) };
  const slippageI = safeInteger(slippage, "slippage");
  const orderId = crypto.randomUUID();
  const positionId = crypto.randomUUID();

  const statements = await db.batch([
    db.prepare(
      "UPDATE account_state SET demo_balance_i=demo_balance_i-?,demo_equity_i=demo_equity_i-?,daily_realized_pnl_i=daily_realized_pnl_i-?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND mode='DEMO' AND demo_balance_i=? AND demo_equity_i=? AND daily_realized_pnl_i=? AND peak_equity_i=? AND daily_pnl_date=date('now') AND EXISTS(SELECT 1 FROM global_controls WHERE uid=? AND enabled=1 AND emergency_stop=0) AND EXISTS(SELECT 1 FROM risk_limits WHERE uid=? AND max_daily_loss_bps=? AND max_drawdown_bps=? AND max_open_positions=? AND max_risk_per_trade_bps=? AND max_notional_exposure_bps=?) AND (SELECT COUNT(*) FROM positions WHERE uid=? AND mode='DEMO' AND status='OPEN')=? AND NOT EXISTS(SELECT 1 FROM positions WHERE uid=? AND mode='DEMO' AND venue=? AND symbol=? AND status='OPEN') AND NOT EXISTS(SELECT 1 FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO')",
    ).bind(
      fee, fee, fee, uid, account.demo_balance_i, account.demo_equity_i, account.daily_realized_pnl_i, account.peak_equity_i,
      uid, uid, limits.max_daily_loss_bps, limits.max_drawdown_bps, limits.max_open_positions,
      limits.max_risk_per_trade_bps, limits.max_notional_exposure_bps, uid, openCount,
      uid, input.venue, input.symbol, uid, input.clientOrderId,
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

export async function closeDemoPosition(db: D1Database, uid: string, positionId: string) {
  const clientOrderId = `close-${positionId}`;
  const prior = await db.prepare("SELECT * FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO'")
    .bind(uid, clientOrderId).first();
  if (prior) return { order: prior, idempotent: true, monetaryScale: Number(MONEY_SCALE) };

  const [position, account, tick] = await Promise.all([
    db.prepare("SELECT * FROM positions WHERE id=? AND uid=? AND mode='DEMO' AND status='OPEN'")
      .bind(positionId, uid).first<{
        id: string; venue: string; symbol: string; side: "BUY" | "SELL";
        quantity_i: number; entry_price_i: number;
      }>(),
    db.prepare("SELECT demo_balance_i,demo_equity_i,daily_realized_pnl_i,daily_pnl_date,peak_equity_i,mode FROM account_state WHERE uid=?")
      .bind(uid).first<{
        demo_balance_i: number; demo_equity_i: number; daily_realized_pnl_i: number;
        daily_pnl_date: string; peak_equity_i: number; mode: string;
      }>(),
    db.prepare("SELECT price_i,bid_i,ask_i,event_time FROM market_ticks WHERE provider=(SELECT venue FROM positions WHERE id=? AND uid=?) AND symbol=(SELECT symbol FROM positions WHERE id=? AND uid=?) ORDER BY event_time DESC,id DESC LIMIT 1")
      .bind(positionId, uid, positionId, uid)
      .first<{price_i:number;bid_i:number|null;ask_i:number|null;event_time:string}>(),
  ]);

  if (!position) throw new DemoOrderError("POSITION_NOT_OPEN", "No open demo position was found", 404);
  if (!account || account.mode !== "DEMO") throw new DemoOrderError("ACCOUNT_NOT_INITIALIZED", "Demo account is unavailable", 409);
  if (!tick) throw new DemoOrderError("NO_MARKET_DATA", "No market price is available for this position", 422);
  if ((tick.bid_i !== null && tick.bid_i <= 0) || (tick.ask_i !== null && tick.ask_i <= 0) ||
      (tick.bid_i !== null && tick.ask_i !== null && tick.ask_i < tick.bid_i)) {
    throw new DemoOrderError("INVALID_MARKET_DATA", "Bid/ask quote is invalid", 422);
  }
  const eventMs = Date.parse(tick.event_time);
  const dataAgeMs = Date.now() - eventMs;
  if (!Number.isFinite(eventMs) || dataAgeMs < 0 || dataAgeMs > 45_000) {
    throw new DemoOrderError("STALE_MARKET_DATA", "Latest market data is stale; position was not closed", 422);
  }
  const price = BigInt(tick.price_i);
  const spreadBook = tick.ask_i !== null && tick.bid_i !== null ? BigInt(tick.ask_i - tick.bid_i) : 0n;
  const spread = spreadBook > ceilDiv(price, 10_000n) ? spreadBook : ceilDiv(price, 10_000n);
  const slippage = ceilDiv(price * 15n, 100_000n);
  const closingSide = position.side === "BUY" ? "SELL" : "BUY";
  const direction = closingSide === "BUY" ? 1n : -1n;
  const fill = price + direction * (spread / 2n + slippage);
  if (fill <= 0n) throw new DemoOrderError("INVALID_FILL_PRICE", "Simulated close price is invalid", 422);

  const entry = BigInt(position.entry_price_i);
  const quantity = BigInt(position.quantity_i);
  const grossProduct = (position.side === "BUY" ? fill - entry : entry - fill) * quantity;
  const grossPnl = grossProduct < 0n ? -ceilDiv(-grossProduct, MONEY_SCALE) : ceilDiv(grossProduct, MONEY_SCALE);
  const fee = ceilDiv(fill * quantity * 4n, MONEY_SCALE * 10_000n);
  const netPnl = grossPnl - fee;
  const fillI = safeInteger(fill, "close fill price");
  const grossPnlI = safeInteger(grossPnl, "realized PnL");
  const feeI = safeInteger(fee, "close fee");
  const netPnlI = safeInteger(netPnl, "net realized PnL");
  const orderId = crypto.randomUUID();

  const statements = await db.batch([
    db.prepare(
      "UPDATE positions SET status='CLOSED',closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND uid=? AND mode='DEMO' AND status='OPEN' AND EXISTS(SELECT 1 FROM account_state WHERE uid=? AND mode='DEMO' AND demo_balance_i=? AND demo_equity_i=? AND daily_realized_pnl_i=? AND peak_equity_i=? AND daily_pnl_date=date('now')) RETURNING *",
    ).bind(positionId, uid, uid, account.demo_balance_i, account.demo_equity_i, account.daily_realized_pnl_i, account.peak_equity_i),
    db.prepare(
      "INSERT INTO orders(id,uid,client_order_id,mode,venue,symbol,side,quantity_i,status,requested_price_i,fill_price_i,fee_i,slippage_i,realized_pnl_i) SELECT ?,?,?, 'DEMO',?,?,?,?,'FILLED',?,?,?,?,? WHERE changes()>0 RETURNING *",
    ).bind(orderId, uid, clientOrderId, position.venue, position.symbol, closingSide, position.quantity_i, tick.price_i, fillI, feeI, safeInteger(slippage,"slippage"), netPnlI),
    db.prepare(
      "UPDATE account_state SET demo_balance_i=MAX(0,demo_balance_i+?),demo_equity_i=demo_equity_i+?,daily_realized_pnl_i=daily_realized_pnl_i+?,peak_equity_i=MAX(peak_equity_i,demo_equity_i+?),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE uid=? AND mode='DEMO' AND demo_balance_i=? AND demo_equity_i=? AND daily_realized_pnl_i=? AND peak_equity_i=? AND daily_pnl_date=date('now') AND changes()>0",
    ).bind(netPnlI, netPnlI, netPnlI, netPnlI, uid, account.demo_balance_i, account.demo_equity_i, account.daily_realized_pnl_i, account.peak_equity_i),
    db.prepare(
      "INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount_i,metadata_json) SELECT ?, 'DEMO',?,'POSITION_CLOSED',?,? WHERE changes()>0",
    ).bind(uid, orderId, grossPnlI, JSON.stringify({ positionId, closePriceI: fillI })),
    db.prepare(
      "INSERT INTO ledger_entries(uid,mode,order_id,entry_type,amount_i,metadata_json) SELECT ?, 'DEMO',?,'TRADE_FEE',?,? WHERE changes()>0",
    ).bind(uid, orderId, -feeI, JSON.stringify({ positionId, feeType: "close" })),
    db.prepare(
      "INSERT INTO audit_events(uid,actor_uid,event_type,details_json) SELECT ?,?,'DEMO_POSITION_CLOSED',? WHERE changes()>0",
    ).bind(uid, uid, JSON.stringify({ positionId, orderId, grossPnlI, feeI, netPnlI })),
  ]);

  const order = statements[1]?.results?.[0] as Record<string, unknown> | undefined;
  if (!order) {
    const duplicate = await db.prepare("SELECT * FROM orders WHERE uid=? AND client_order_id=? AND mode='DEMO'")
      .bind(uid, clientOrderId).first();
    if (duplicate) return { order: duplicate, idempotent: true, monetaryScale: Number(MONEY_SCALE) };
    throw new DemoOrderError("POSITION_CLOSE_CONFLICT", "Position or account changed while closing; refresh and retry", 409);
  }
  return {
    order,
    idempotent: false,
    settlement: { grossPnlI, feeI, netPnlI, closePriceI: fillI },
    monetaryScale: Number(MONEY_SCALE),
  };
}
