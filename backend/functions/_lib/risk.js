import { canonicalSymbol, isTradableSymbol, TRADING_SYMBOLS } from './trading-universe.js';

// Server-side risk validation. The server never trusts the client's own risk checks.
export function limitsFromEnv(env) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    minCapitalUsd: 1,
    maxCapitalUsd: n(env.MAX_CAPITAL_USD, 1000),
    maxLeverage: n(env.MAX_LEVERAGE, 50),
    maxSlPercent: n(env.MAX_SL_PERCENT, 2.5),
    riskPerTradePercent: Math.min(2, n(env.RISK_PER_TRADE_PERCENT, 1)),
    maxOrderNotionalUsd: n(env.MAX_ORDER_NOTIONAL_USD, 500),
    maxOpenPositions: Math.max(1, Math.floor(n(env.MAX_OPEN_POSITIONS, 8))),
    maxTotalExposureUsd: n(env.MAX_TOTAL_EXPOSURE_USD, 2500),
    maxSymbolExposureUsd: n(env.MAX_SYMBOL_EXPOSURE_USD, 1000),
    minRewardToRisk: 1,
  };
}

/**
 * Owner-controlled execution policy.
 *  STRATEGY_GOVERNANCE_MODE: enforce (default) | self_approve
 *    self_approve: the Live UID allow-list is the owner's approval, so a strategy order needs no per-strategy D1 validation
 *    or approval row. enforce: Live strategy orders need a validated experiment (score >= 80), a live approval row and
 *    no permanent rejection. self_approve is an explicit owner override. Unknown values fail closed to enforce.
 *  PORTFOLIO_RISK_MODE:      enforce (default) | advisory      - advisory logs exposure breaches instead of blocking
 *  GOLD_EXECUTION_OWNER:     app (default) | server | both    - which side may place live retest-agent orders (name kept for existing deployments)
 * The Live UID allow-list, per-trade risk sizing, enforced exposure limits, session and market-hours checks, and the
 * independent take-profit / profit-lock TPSL configuration are not changed by strategy governance.
 */
export function riskPolicyFromEnv(env = {}) {
  const pick = (value, allowed, fallback) => {
    const s = String(value ?? '').trim().toLowerCase();
    return allowed.includes(s) ? s : fallback;
  };
  return {
    governance: pick(env.STRATEGY_GOVERNANCE_MODE, ['enforce', 'self_approve'], 'enforce'),
    portfolio: pick(env.PORTFOLIO_RISK_MODE, ['enforce', 'advisory'], 'enforce'),
    goldOwner: pick(env.GOLD_EXECUTION_OWNER, ['both', 'server', 'app'], 'app'),
  };
}

export function isWeekendUtc(date = new Date()) {
  const d = date.getUTCDay();
  return d === 0 || d === 6;
}

/** @returns {{ok: boolean, errors: string[], order?: object}} */
export function validateOrder(body, limits, now = new Date()) {
  const errors = [];
  const b = body && typeof body === 'object' ? body : {};
  const order = {
    clientOrderId: String(b.clientOrderId ?? ''),
    symbol: canonicalSymbol(b.symbol),
    exchange: String(b.exchange ?? '').toLowerCase(),
    side: String(b.side ?? ''),
    capitalUsd: Number(b.capitalUsd),
    leverage: Number(b.leverage),
    tpPercent: Number(b.tpPercent),
    slPercent: Number(b.slPercent),
    positionNotionalUsd: 0,
    riskBudgetUsd: 0,
  };
  if (!/^[A-Za-z0-9-]{8,36}$/.test(order.clientOrderId)) errors.push('clientOrderId must be 8-36 chars [A-Za-z0-9-]');
  if (!/^[A-Z0-9]{3,20}$/.test(order.symbol)) errors.push('symbol is invalid');
  else if (!isTradableSymbol(order.symbol, limits.allowedSymbols ?? TRADING_SYMBOLS)) {
    errors.push(`symbol is not traded: only ${(limits.allowedSymbols ?? TRADING_SYMBOLS).join(', ') || 'none selected'}`);
  }
  if (order.exchange !== 'bitget') errors.push('exchange must be bitget');
  if (!['LONG', 'SHORT'].includes(order.side)) errors.push('side must be LONG or SHORT');
  if (!Number.isFinite(order.capitalUsd) || order.capitalUsd < limits.minCapitalUsd) errors.push(`capitalUsd must be >= ${limits.minCapitalUsd}`);
  if (order.capitalUsd > limits.maxCapitalUsd) errors.push(`capitalUsd exceeds cap ${limits.maxCapitalUsd}`);
  if (!Number.isInteger(order.leverage) || order.leverage < 1 || order.leverage > limits.maxLeverage) errors.push(`leverage must be an integer 1-${limits.maxLeverage}`);
  const orderNotionalUsd = order.capitalUsd * order.leverage;
  if (!Number.isFinite(orderNotionalUsd) || orderNotionalUsd > limits.maxOrderNotionalUsd) errors.push(`order notional exceeds cap ${limits.maxOrderNotionalUsd} USD`);
  if (!(order.slPercent > 0) || order.slPercent > limits.maxSlPercent) errors.push(`slPercent must be >0 and <= ${limits.maxSlPercent}`);
  if (!(order.tpPercent > 0)) errors.push('tpPercent must be > 0');
  if (order.slPercent > 0 && order.tpPercent / order.slPercent < limits.minRewardToRisk) errors.push(`reward-to-risk must be >= ${limits.minRewardToRisk}`);
  if (order.slPercent > 0 && Number.isFinite(order.capitalUsd)) {
    // capitalUsd is the maximum margin allocation; size is capped by both leverage and a fixed
    // percentage of allocated capital at risk to the structural invalidation level.
    order.riskBudgetUsd = order.capitalUsd * (limits.riskPerTradePercent / 100);
    const riskSizedNotional = order.riskBudgetUsd / (order.slPercent / 100);
    order.positionNotionalUsd = Math.min(order.capitalUsd * order.leverage, riskSizedNotional, limits.maxOrderNotionalUsd);
    if (!(order.positionNotionalUsd > 0) || !Number.isFinite(order.positionNotionalUsd)) errors.push('risk-based position size is invalid');
  }
  // USDT perpetual futures trade 24/7; weekends are valid scalping sessions.
  return { ok: errors.length === 0, errors, order };
}


/**
 * Server-side portfolio exposure gate. Positions must come from the authenticated exchange account.
 * mode 'enforce' (default): breaches and unknown/unavailable positions block the order (fail closed).
 * mode 'advisory': the same findings are returned as `warnings` and the order is allowed.
 */
export function validatePortfolioExposure(order, positions, limits, mode = 'enforce') {
  const advisory = mode === 'advisory';
  const finish = (errors, extra = {}) => (advisory
    ? { ok: true, advisory: true, errors: [], warnings: errors, ...extra }
    : { ok: errors.length === 0, errors, ...extra });
  if (!Array.isArray(positions)) return finish(['open positions are unavailable']);
  const open = positions.filter((p) => Number(p?.size) > 0);
  if (open.some((p) => !Number.isFinite(Number(p.notionalUsd)) || Number(p.notionalUsd) <= 0)) {
    return finish(['an open position has unknown notional; exposure cannot be verified']);
  }
  const currentTotal = open.reduce((sum, p) => sum + Number(p.notionalUsd), 0);
  const currentSymbol = open.filter((p) => p.symbol === order.symbol)
    .reduce((sum, p) => sum + Number(p.notionalUsd), 0);
  const nextNotional = Number(order.positionNotionalUsd) > 0 ? Number(order.positionNotionalUsd) : order.capitalUsd * order.leverage;
  const errors = [];
  if (open.length >= limits.maxOpenPositions) errors.push(`open position count ${open.length} reached limit ${limits.maxOpenPositions}`);
  if (currentTotal + nextNotional > limits.maxTotalExposureUsd) {
    errors.push(`total exposure ${(currentTotal + nextNotional).toFixed(2)} exceeds ${limits.maxTotalExposureUsd} USD`);
  }
  if (currentSymbol + nextNotional > limits.maxSymbolExposureUsd) {
    errors.push(`symbol exposure ${(currentSymbol + nextNotional).toFixed(2)} exceeds ${limits.maxSymbolExposureUsd} USD for ${order.symbol}`);
  }
  return finish(errors, { currentTotal, currentSymbol, nextNotional });
}
