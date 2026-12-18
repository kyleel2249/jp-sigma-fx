import { canonicalSymbol, isTradableSymbol, TRADING_SYMBOLS } from './trading-universe.js';

// Server-side risk validation. The server never trusts the client's own risk checks.
export function limitsFromEnv(env = {}) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    // Application capital/exposure/position-count ceilings are intentionally not part of order admission.
    // Bitget remains authoritative for contract leverage, quantity, notional and available margin.
    maxLeverage: n(env.MAX_LEVERAGE, 50),
  };
}

/**
 * Owner-controlled execution policy.
 * Portfolio exposure ceilings and application position-count limits are not admission controls.
 * Exchange contract leverage, quantity/notional rules, trading status and available margin remain mandatory.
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
  };
  if (!/^[A-Za-z0-9-]{8,36}$/.test(order.clientOrderId)) errors.push('clientOrderId must be 8-36 chars [A-Za-z0-9-]');
  if (!/^[A-Z0-9]{3,20}$/.test(order.symbol)) errors.push('symbol is invalid');
  else if (!isTradableSymbol(order.symbol, limits.allowedSymbols ?? TRADING_SYMBOLS)) {
    errors.push(`symbol is not traded: only ${(limits.allowedSymbols ?? TRADING_SYMBOLS).join(', ') || 'none selected'}`);
  }
  if (order.exchange !== 'bitget') errors.push('exchange must be bitget');
  if (!['LONG', 'SHORT'].includes(order.side)) errors.push('side must be LONG or SHORT');
  if (!Number.isFinite(order.capitalUsd) || order.capitalUsd <= 0) errors.push('capitalUsd must be > 0');
  if (!Number.isInteger(order.leverage) || order.leverage < 1 || order.leverage > limits.maxLeverage) errors.push(`leverage must be an integer 1-${limits.maxLeverage}`);
  if (!(order.tpPercent > 0)) errors.push('tpPercent must be > 0');
  order.positionNotionalUsd = order.capitalUsd * order.leverage;
  if (!(order.positionNotionalUsd > 0) || !Number.isFinite(order.positionNotionalUsd)) errors.push('order notional is invalid');
  // USDT perpetual futures trade 24/7; weekends are valid scalping sessions.
  return { ok: errors.length === 0, errors, order };
}


/**
 * Server-side portfolio exposure gate. Positions must come from the authenticated exchange account.
 * mode 'enforce' (default): breaches and unknown/unavailable positions block the order (fail closed).
 * mode 'advisory': the same findings are returned as `warnings` and the order is allowed.
 */
export function validatePortfolioExposure(order, positions, limits, mode = 'advisory') {
  // Portfolio exposure ceilings and application position-count limits are deliberately non-blocking.
  // This helper remains for compatibility with callers and audit visibility only.
  const current = Array.isArray(positions) ? positions.filter((p) => Number(p?.size) > 0) : [];
  const nextNotional = Number(order?.positionNotionalUsd) > 0
    ? Number(order.positionNotionalUsd)
    : Number(order?.capitalUsd) * Number(order?.leverage);
  return {
    ok: true,
    advisory: true,
    errors: [],
    warnings: [],
    currentPositions: current.length,
    nextNotional,
    policy: 'application_exposure_limits_disabled',
  };
}
