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
  try {
    await db.batch([
      db.prepare("UPDATE demo_positions SET status = 'CLOSED', closed_at = ?, exit_price = ?, realised_pnl_usdt = ?, fee_close_usdt = ? WHERE uid = ? AND position_id = ? AND status = 'OPEN'").bind(now, round(exitPrice), round(netPnl), round(closeFee), uid, positionId),
      db.prepare('UPDATE demo_wallets SET balance_usdt = balance_usdt + ?, updated_at = ? WHERE uid = ?').bind(walletCredit, now, uid),
      db.prepare('INSERT INTO demo_fills(uid,fill_id,client_order_id,position_id,symbol,side,quantity,price,fee_usdt,liquidity_type,simulated,simulated_at) VALUES(?,?,?,?,?,?,?,?,?,?,1,?)').bind(uid, fillId, position.client_order_id, positionId, position.symbol, position.side === 'LONG' ? 'SELL_CLOSE' : 'BUY_CLOSE', position.quantity, round(exitPrice), round(closeFee), 'SIMULATED_MARKET_CLOSE', now)
    ]);
  } catch { return { ok: false, status: 503, error: 'demo_close_write_failed' }; }
  return { ok: true, mode: 'demo', simulated: true, positionId, exitPrice: round(exitPrice), grossPnlUsdt: round(grossPnl), netPnlUsdt: round(netPnl), closeFeeUsdt: round(closeFee), message: 'Demo position closed in the isolated virtual ledger. No exchange order was sent.' };
}
export async function demoSnapshot({ db, uid, now = Date.now() }) {
  if (!db || !uid) return { ok: false, error: 'demo_ledger_unavailable' };
  const wallet = await db.prepare('SELECT balance_usdt, initial_balance_usdt, updated_at FROM demo_wallets WHERE uid = ?').bind(uid).first();
  const positions = await db.prepare("SELECT * FROM demo_positions WHERE uid = ? AND status = 'OPEN' ORDER BY opened_at DESC").bind(uid).all();
  const orders = await db.prepare('SELECT * FROM demo_orders WHERE uid = ? ORDER BY created_at DESC LIMIT 100').bind(uid).all();
  const fills = await db.prepare('SELECT * FROM demo_fills WHERE uid = ? ORDER BY simulated_at DESC LIMIT 200').bind(uid).all();
  const trades = await db.prepare("SELECT * FROM demo_positions WHERE uid = ? AND status = 'CLOSED' ORDER BY closed_at DESC LIMIT 100").bind(uid).all();
  return { ok: true, mode: 'demo', simulated: true, now, wallet: wallet || null, positions: positions?.results || [], orders: orders?.results || [], fills: fills?.results || [], trades: trades?.results || [] };
}