const DEFAULT_INITIAL_BALANCE = 10_000;
const DEFAULT_FEE_BPS = 6;
const DEFAULT_SLIPPAGE_BPS = 1.5;
const finitePositive = (n) => Number.isFinite(Number(n)) && Number(n) > 0;
const round = (n, dp = 10) => Number(Number(n).toFixed(dp));

/** Deterministic market execution model. Prices must come from a fresh exchange quote; no mid/last fallback is invented. */
export function simulateMarketFill({ side, bid, ask, notionalUsd, feeBps = DEFAULT_FEE_BPS, slippageBps = DEFAULT_SLIPPAGE_BPS }) {
  const direction = String(side || '').toUpperCase();
  const b = Number(bid), a = Number(ask), notional = Number(notionalUsd);
  const feeRate = Number(feeBps) / 10_000, slipRate = Number(slippageBps) / 10_000;
  if (!['LONG', 'SHORT'].includes(direction) || !finitePositive(b) || !finitePositive(a) || a < b ||
      !finitePositive(notional) || !Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.01 ||
      !Number.isFinite(slipRate) || slipRate < 0 || slipRate > 0.01) return { ok: false, error: 'demo_market_snapshot_invalid' };
  const executable = direction === 'LONG' ? a : b;
  const fillPrice = executable * (direction === 'LONG' ? 1 + slipRate : 1 - slipRate);
  if (!finitePositive(fillPrice)) return { ok: false, error: 'demo_fill_price_invalid' };
  const quantity = notional / fillPrice;
  const fee = notional * feeRate;
  return { ok: true, side: direction, bid: b, ask: a, spreadBps: ((a - b) / ((a + b) / 2)) * 10_000,
    executablePrice: executable, fillPrice: round(fillPrice), quantity: round(quantity), notionalUsd: notional,
    feeUsdt: round(fee), feeBps: feeRate * 10_000, slippageBps: slipRate * 10_000, liquidityType: 'SIMULATED_MARKET' };
}

/** Writes a virtual fill and position only. This module intentionally has no exchange client or credentials dependency. */
export async function placeDemoOrder({ db, uid, order, quote, env = {}, now = Date.now() }) {
  if (!db || typeof db.prepare !== 'function' || !uid || !order || !quote) return { ok: false, status: 503, error: 'demo_ledger_unavailable' };
  const observedAt = Number(quote.observedAtMs);
  if (!Number.isFinite(observedAt) || now < observedAt || now - observedAt > 15_000) return { ok: false, status: 409, error: 'demo_market_data_stale' };
  const initial = Number(env.DEMO_INITIAL_BALANCE_USDT || DEFAULT_INITIAL_BALANCE);
  const feeBps = Number(env.DEMO_FEE_BPS ?? DEFAULT_FEE_BPS);
  const slippageBps = Number(env.DEMO_SLIPPAGE_BPS ?? DEFAULT_SLIPPAGE_BPS);
  if (!finitePositive(initial)) return { ok: false, status: 503, error: 'demo_wallet_configuration_invalid' };
  const fill = simulateMarketFill({ side: order.side, bid: quote.bid, ask: quote.ask, notionalUsd: order.positionNotionalUsd, feeBps, slippageBps });
  if (!fill.ok) return { ok: false, status: 422, error: fill.error };
  const clientId = String(order.clientOrderId || '').trim();
  if (!clientId || clientId.length > 128) return { ok: false, status: 422, error: 'demo_client_order_id_invalid' };
  const existing = await db.prepare('SELECT client_order_id, fill_price, quantity, fee_usdt FROM demo_orders WHERE uid = ? AND client_order_id = ?').bind(uid, clientId).first();
  if (existing) return { ok: true, duplicate: true, mode: 'demo', simulated: true, clientOrderId: clientId, entryPrice: existing.fill_price, quantity: existing.quantity, feeUsdt: existing.fee_usdt };
  const positionId = `demo-${clientId}`;
  await db.prepare('INSERT OR IGNORE INTO demo_wallets(uid,balance_usdt,initial_balance_usdt,updated_at) VALUES(?,?,?,?)').bind(uid, initial, initial, now).run();
  const wallet = await db.prepare('SELECT balance_usdt FROM demo_wallets WHERE uid = ?').bind(uid).first();
  const used = await db.prepare("SELECT COALESCE(SUM(margin_usdt),0) AS used FROM demo_positions WHERE uid = ? AND status = 'OPEN'").bind(uid).first();
  const margin = Number(order.positionNotionalUsd) / Number(order.leverage);
  const required = margin + fill.feeUsdt;
  const available = Number(wallet?.balance_usdt || 0) - Number(used?.used || 0);
  if (!finitePositive(margin) || required > available) return { ok: false, status: 422, error: 'demo_insufficient_virtual_margin', availableUsdt: round(Math.max(0, available)), requiredUsdt: round(required) };
  const tp = Number(order.tpPercent);
  const takeProfit = finitePositive(tp) ? fill.fillPrice * (1 + (order.side === 'LONG' ? 1 : -1) * tp / 100) : null;
  const snapshot = JSON.stringify({ source: 'bitget_public_ticker', observedAtMs: observedAt, bid: fill.bid, ask: fill.ask, spreadBps: fill.spreadBps, executablePrice: fill.executablePrice, feeBps: fill.feeBps, slippageBps: fill.slippageBps, simulated: true });
  try {
    await db.batch([
      db.prepare('INSERT INTO demo_orders(uid,client_order_id,symbol,side,strategy_id,agent_id,bot_id,notional_usd,leverage,quantity,requested_price,fill_price,fee_usdt,status,market_snapshot_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(uid, clientId, order.symbol, order.side, order.strategyId || null, order.agentId || null, order.botId || null, order.positionNotionalUsd, order.leverage, fill.quantity, fill.executablePrice, fill.fillPrice, fill.feeUsdt, 'FILLED_SIMULATED', snapshot, now),
      db.prepare('INSERT INTO demo_positions(uid,position_id,client_order_id,symbol,side,strategy_id,agent_id,bot_id,quantity,entry_price,notional_usd,margin_usdt,fee_open_usdt,take_profit_price,status,opened_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(uid, positionId, clientId, order.symbol, order.side, order.strategyId || null, order.agentId || null, order.botId || null, fill.quantity, fill.fillPrice, order.positionNotionalUsd, margin, fill.feeUsdt, takeProfit, 'OPEN', now),
      db.prepare('INSERT INTO demo_fills(uid,fill_id,client_order_id,position_id,symbol,side,quantity,price,fee_usdt,liquidity_type,simulated,simulated_at) VALUES(?,?,?,?,?,?,?,?,?,?,1,?)').bind(uid, `fill-${clientId}`, clientId, positionId, order.symbol, order.side, fill.quantity, fill.fillPrice, fill.feeUsdt, fill.liquidityType, now),
      db.prepare('UPDATE demo_wallets SET balance_usdt = balance_usdt - ?, updated_at = ? WHERE uid = ?').bind(fill.feeUsdt, now, uid)
    ]);
  } catch (error) {
    const duplicate = await db.prepare('SELECT client_order_id FROM demo_orders WHERE uid = ? AND client_order_id = ?').bind(uid, clientId).first().catch(() => null);
    if (duplicate) return { ok: true, duplicate: true, mode: 'demo', simulated: true, clientOrderId: clientId, entryPrice: fill.fillPrice, quantity: fill.quantity, feeUsdt: fill.feeUsdt };
    return { ok: false, status: 503, error: 'demo_ledger_write_failed' };
  }
  return { ok: true, mode: 'demo', simulated: true, clientOrderId: clientId, positionId, entryPrice: fill.fillPrice, quantity: fill.quantity,
    notionalUsd: fill.notionalUsd, feeUsdt: fill.feeUsdt, spreadBps: round(fill.spreadBps, 4), slippageBps: fill.slippageBps,
    message: 'Simulated market fill recorded in the isolated Demo ledger. No Bitget order was submitted.' };
}

export async function closeDemoPosition({ db, uid, positionId, quote, env = {}, now = Date.now() }) {
  if (!db || !uid || !positionId) return { ok: false, status: 400, error: 'demo_close_input_invalid' };
  const observedAt = Number(quote?.observedAtMs);
  if (!Number.isFinite(observedAt) || now < observedAt || now - observedAt > 15_000) return { ok: false, status: 409, error: 'demo_market_data_stale' };
  const position = await db.prepare("SELECT * FROM demo_positions WHERE uid = ? AND position_id = ? AND status = 'OPEN'").bind(uid, positionId).first();
  if (!position) return { ok: false, status: 404, error: 'demo_position_not_found_or_closed' };
  const bid = Number(quote.bid), ask = Number(quote.ask);
  if (!finitePositive(bid) || !finitePositive(ask) || ask < bid) return { ok: false, status: 422, error: 'demo_market_snapshot_invalid' };
  const slippageBps = Number(env.DEMO_SLIPPAGE_BPS ?? DEFAULT_SLIPPAGE_BPS);
  const feeBps = Number(env.DEMO_FEE_BPS ?? DEFAULT_FEE_BPS);
  if (!Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps > 100 || !Number.isFinite(feeBps) || feeBps < 0 || feeBps > 100) return { ok: false, status: 503, error: 'demo_simulator_configuration_invalid' };
  const exitPrice = (position.side === 'LONG' ? bid : ask) * (position.side === 'LONG' ? 1 - slippageBps / 10_000 : 1 + slippageBps / 10_000);
  const direction = position.side === 'LONG' ? 1 : -1;
  const grossPnl = (exitPrice - Number(position.entry_price)) * Number(position.quantity) * direction;
  const closeFee = Number(position.quantity) * exitPrice * feeBps / 10_000;
  const netPnl = grossPnl - Number(position.fee_open_usdt) - closeFee;
  // Margin is reserved in the open-position sum, not debited from wallet balance; release is implicit on close.
  const walletCredit = grossPnl - closeFee;
  const fillId = `close-${position.client_order_id}`;
  // The wallet credit and the fill run only while the position is still OPEN, and the status flips last in the same
  // transaction. A reset or a second close that got there first therefore cannot be paid out twice.
  const stillOpen = "EXISTS (SELECT 1 FROM demo_positions WHERE uid = ? AND position_id = ? AND status = 'OPEN')";
  let results;
  try {
    results = await db.batch([
      db.prepare(`UPDATE demo_wallets SET balance_usdt = balance_usdt + ?, updated_at = ? WHERE uid = ? AND ${stillOpen}`).bind(walletCredit, now, uid, uid, positionId),
      db.prepare(`INSERT INTO demo_fills(uid,fill_id,client_order_id,position_id,symbol,side,quantity,price,fee_usdt,liquidity_type,simulated,simulated_at) SELECT ?,?,?,?,?,?,?,?,?,?,1,? WHERE ${stillOpen}`).bind(uid, fillId, position.client_order_id, positionId, position.symbol, position.side === 'LONG' ? 'SELL_CLOSE' : 'BUY_CLOSE', position.quantity, round(exitPrice), round(closeFee), 'SIMULATED_MARKET_CLOSE', now, uid, positionId),
      db.prepare("UPDATE demo_positions SET status = 'CLOSED', closed_at = ?, exit_price = ?, realised_pnl_usdt = ?, fee_close_usdt = ? WHERE uid = ? AND position_id = ? AND status = 'OPEN'").bind(now, round(exitPrice), round(netPnl), round(closeFee), uid, positionId)
    ]);
  } catch { return { ok: false, status: 503, error: 'demo_close_write_failed' }; }
  if (results?.[2]?.meta && Number(results[2].meta.changes) === 0) return { ok: false, status: 404, error: 'demo_position_not_found_or_closed' };
  return { ok: true, mode: 'demo', simulated: true, positionId, exitPrice: round(exitPrice), grossPnlUsdt: round(grossPnl), netPnlUsdt: round(netPnl), closeFeeUsdt: round(closeFee), message: 'Demo position closed in the isolated virtual ledger. No exchange order was sent.' };
}

/**
 * Each open position valued as closeDemoPosition would close it now: same side of the quote, slippage and fee.
 * Value fields are null without a fresh quote. The liquidation price is indicative only; Demo never liquidates.
 */
export function describeOpenPositions(positions, quotes, env = {}, now = Date.now()) {
  const slip = Number(env.DEMO_SLIPPAGE_BPS ?? DEFAULT_SLIPPAGE_BPS) / 10_000;
  const feeRate = Number(env.DEMO_FEE_BPS ?? DEFAULT_FEE_BPS) / 10_000;
  return positions.map((p) => {
    const long = p.side === 'LONG', dir = long ? 1 : -1;
    const entry = Number(p.entry_price), qty = Number(p.quantity), margin = Number(p.margin_usdt), openFee = Number(p.fee_open_usdt);
    const leverage = margin > 0 ? round(Number(p.notional_usd) / margin, 4) : null;
    const q = quotes?.get(p.symbol);
    const mark = long ? Number(q?.bid) : Number(q?.ask);
    const fresh = finitePositive(mark) && Math.abs(now - Number(q?.observedAtMs)) <= QUOTE_MAX_AGE_MS;
    const out = { ...p, leverage, liquidation_price_est: leverage > 1 ? round(entry * (1 - dir / leverage), 8) : null,
      breakeven_price: qty > 0 ? round((entry + dir * openFee / qty) / ((1 - dir * feeRate) * (1 - dir * slip)), 8) : null,
      mark_price: null, gross_pnl_usdt: null, slippage_est_usdt: null, fee_close_est_usdt: null, net_pnl_usdt: null };
    if (!fresh) return out;
    const exit = mark * (1 - dir * slip);
    const gross = (mark - entry) * qty * dir, slippage = (mark - exit) * qty * dir, closeFee = qty * exit * feeRate;
    return { ...out, mark_price: mark, gross_pnl_usdt: round(gross, 8), slippage_est_usdt: round(slippage, 8),
      fee_close_est_usdt: round(closeFee, 8), net_pnl_usdt: round(gross - slippage - openFee - closeFee, 8) };
  });
}

export const DEMO_MIN_AMOUNT_USDT = 1;
export const DEMO_MAX_AMOUNT_USDT = 1_000_000_000;
const QUOTE_MAX_AGE_MS = 15_000;

export function defaultDemoBalance(env = {}) {
  const configured = Number(env.DEMO_INITIAL_BALANCE_USDT || DEFAULT_INITIAL_BALANCE);
  return finitePositive(configured) ? configured : DEFAULT_INITIAL_BALANCE;
}

/** Mark-to-market of open positions at the closing side of each quote. Null when any position lacks a fresh quote. */
export function unrealisedPnl(positions, quotes, now = Date.now()) {
  let total = 0;
  for (const p of positions) {
    const q = quotes?.get(p.symbol);
    const mark = p.side === 'LONG' ? Number(q?.bid) : Number(q?.ask);
    if (!finitePositive(mark) || !(Math.abs(now - Number(q?.observedAtMs)) <= QUOTE_MAX_AGE_MS)) return null;
    total += (mark - Number(p.entry_price)) * Number(p.quantity) * (p.side === 'LONG' ? 1 : -1);
  }
  return round(total, 8);
}

function parseAmount(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^\d+(\.\d+)?$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= DEMO_MIN_AMOUNT_USDT && n <= DEMO_MAX_AMOUNT_USDT ? round(n, 8) : null;
}

/**
 * Manual edits of the virtual wallet. Demo only: there is no exchange client here and Live balances are never touched.
 *  - set_balance: wallet cash becomes the amount; open positions stay.
 *  - set_equity:  cash is chosen so that cash + unrealised P&L equals the amount; needs fresh quotes.
 *  - reset:       open positions are discarded (kept in history as RESET) and cash and starting amount become the amount.
 */
export async function adjustDemoWallet({ db, uid, action, amountUsdt, quotes, env = {}, now = Date.now(), eventId = crypto.randomUUID() }) {
  if (!db || !uid) return { ok: false, status: 503, error: 'demo_ledger_unavailable' };
  if (!['set_balance', 'set_equity', 'reset'].includes(action)) return { ok: false, status: 400, error: 'demo_wallet_action_invalid' };
  const omitted = amountUsdt === undefined || amountUsdt === null;
  const initial = defaultDemoBalance(env);
  try {
    await db.prepare('INSERT OR IGNORE INTO demo_wallets(uid,balance_usdt,initial_balance_usdt,updated_at) VALUES(?,?,?,?)').bind(uid, initial, initial, now).run();
    const wallet = await db.prepare('SELECT balance_usdt, initial_balance_usdt FROM demo_wallets WHERE uid = ?').bind(uid).first();
    // A reset with no amount restores the saved starting amount.
    const amount = action === 'reset' && omitted ? Number(wallet.initial_balance_usdt) : parseAmount(amountUsdt);
    if (amount === null || !finitePositive(amount)) return { ok: false, status: 422, error: 'demo_amount_invalid', minUsdt: DEMO_MIN_AMOUNT_USDT, maxUsdt: DEMO_MAX_AMOUNT_USDT };
    const open = (await db.prepare("SELECT symbol, side, quantity, entry_price, margin_usdt FROM demo_positions WHERE uid = ? AND status = 'OPEN'").bind(uid).all())?.results || [];
    const reserved = open.reduce((sum, p) => sum + Number(p.margin_usdt), 0);

    let balance = amount;
    if (action === 'set_equity') {
      const pnl = unrealisedPnl(open, quotes, now);
      if (pnl === null) return { ok: false, status: 409, error: 'demo_market_data_stale' };
      balance = round(amount - pnl, 8);
    }
    if (action !== 'reset' && balance < reserved) {
      return { ok: false, status: 422, error: 'demo_amount_below_reserved_margin', reservedMarginUsdt: round(reserved, 8), minimumUsdt: round(amount + (reserved - balance), 8) };
    }

    const discarded = action === 'reset' ? open.length : 0;
    const statements = [];
    if (action === 'reset') {
      statements.push(db.prepare("UPDATE demo_positions SET status = 'RESET', closed_at = ? WHERE uid = ? AND status = 'OPEN'").bind(now, uid));
      statements.push(db.prepare('UPDATE demo_wallets SET balance_usdt = ?, initial_balance_usdt = ?, updated_at = ? WHERE uid = ?').bind(balance, balance, now, uid));
    } else {
      statements.push(db.prepare('UPDATE demo_wallets SET balance_usdt = ?, updated_at = ? WHERE uid = ?').bind(balance, now, uid));
    }
    statements.push(db.prepare('INSERT INTO demo_wallet_events(uid,event_id,action,amount_usdt,balance_before_usdt,balance_after_usdt,positions_discarded,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(uid, eventId, action, amount, Number(wallet.balance_usdt), balance, discarded, now));
    await db.batch(statements);
    return { ok: true, mode: 'demo', simulated: true, action, amountUsdt: amount, balanceUsdt: balance, positionsDiscarded: discarded };
  } catch { return { ok: false, status: 503, error: 'demo_wallet_write_failed' }; }
}

export async function closeAllDemoPositions({ db, uid, positions, quotes, env = {}, now = Date.now() }) {
  const closed = [], failed = [];
  for (const p of positions) {
    const quote = quotes.get(p.symbol);
    const result = quote ? await closeDemoPosition({ db, uid, positionId: p.position_id, quote, env, now })
      : { ok: false, error: 'demo_market_data_unavailable' };
    // Already closed or reset by someone else: it is no longer open, which is what was asked for.
    if (result.ok || result.error === 'demo_position_not_found_or_closed') closed.push(p.position_id);
    else failed.push({ positionId: p.position_id, symbol: p.symbol, error: result.error });
  }
  return { ok: true, mode: 'demo', simulated: true, closed, failed };
}

export async function setDemoHistory({ db, uid, action, now = Date.now() }) {
  if (!db || !uid) return { ok: false, status: 503, error: 'demo_ledger_unavailable' };
  if (!['clear', 'restore'].includes(action)) return { ok: false, status: 400, error: 'demo_history_action_invalid' };
  const clearedAt = action === 'clear' ? now : 0;
  try {
    await db.prepare('INSERT INTO demo_history_marks(uid,cleared_at) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET cleared_at = excluded.cleared_at').bind(uid, clearedAt).run();
    return { ok: true, mode: 'demo', simulated: true, action, clearedAt };
  } catch { return { ok: false, status: 503, error: 'demo_history_write_failed' }; }
}

export async function demoSnapshot({ db, uid, quotes, env = {}, now = Date.now() }) {
  if (!db || !uid) return { ok: false, error: 'demo_ledger_unavailable' };
  const wallet = await db.prepare('SELECT balance_usdt, initial_balance_usdt, updated_at FROM demo_wallets WHERE uid = ?').bind(uid).first();
  const positions = await db.prepare("SELECT * FROM demo_positions WHERE uid = ? AND status = 'OPEN' ORDER BY opened_at DESC").bind(uid).all();
  // The history tables arrive with migrations 0029/0030; an older database still serves the rest of the snapshot.
  let clearedAt = 0;
  try { clearedAt = Number((await db.prepare('SELECT cleared_at FROM demo_history_marks WHERE uid = ?').bind(uid).first())?.cleared_at || 0); } catch { clearedAt = 0; }
  const orders = await db.prepare('SELECT * FROM demo_orders WHERE uid = ? AND created_at > ? ORDER BY created_at DESC LIMIT 100').bind(uid, clearedAt).all();
  const fills = await db.prepare('SELECT * FROM demo_fills WHERE uid = ? AND simulated_at > ? ORDER BY simulated_at DESC LIMIT 200').bind(uid, clearedAt).all();
  const trades = await db.prepare("SELECT * FROM demo_positions WHERE uid = ? AND status = 'CLOSED' AND closed_at > ? ORDER BY closed_at DESC LIMIT 100").bind(uid, clearedAt).all();
  const open = positions?.results || [];
  const cash = wallet ? Number(wallet.balance_usdt) : defaultDemoBalance(env);
  const reserved = round(open.reduce((sum, p) => sum + Number(p.margin_usdt), 0), 8);
  const unrealised = unrealisedPnl(open, quotes, now);
  const account = { balanceUsdt: cash, reservedMarginUsdt: reserved, availableUsdt: round(Math.max(0, cash - reserved), 8),
    unrealisedPnlUsdt: unrealised, equityUsdt: unrealised === null ? null : round(cash + unrealised, 8),
    startingBalanceUsdt: wallet ? Number(wallet.initial_balance_usdt) : defaultDemoBalance(env) };
  // The audit table arrives with migration 0029; an older database still serves the rest of the snapshot.
  let walletEvents = [];
  try { walletEvents = (await db.prepare('SELECT action, amount_usdt, balance_after_usdt, positions_discarded, created_at FROM demo_wallet_events WHERE uid = ? AND created_at > ? ORDER BY created_at DESC LIMIT 10').bind(uid, clearedAt).all())?.results || []; } catch { walletEvents = []; }
  return { ok: true, mode: 'demo', simulated: true, now, account, walletEvents, historyClearedAt: clearedAt, wallet: wallet || null, positions: describeOpenPositions(open, quotes, env, now), orders: orders?.results || [], fills: fills?.results || [], trades: trades?.results || [] };
}