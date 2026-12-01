// Server-side risk validation. The server never trusts the client's own risk checks.
export function limitsFromEnv(env) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    minCapitalUsd: 1,
    maxCapitalUsd: n(env.MAX_CAPITAL_USD, 1000),
    maxLeverage: n(env.MAX_LEVERAGE, 20),
    maxSlPercent: n(env.MAX_SL_PERCENT, 2),
    minRewardToRisk: 1,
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
    symbol: String(b.symbol ?? ''),
    exchange: String(b.exchange ?? '').toLowerCase(),
    side: String(b.side ?? ''),
    capitalUsd: Number(b.capitalUsd),
    leverage: Number(b.leverage),
    tpPercent: Number(b.tpPercent),
    slPercent: Number(b.slPercent),
  };
  if (!/^[A-Za-z0-9-]{8,36}$/.test(order.clientOrderId)) errors.push('clientOrderId must be 8-36 chars [A-Za-z0-9-]');
  if (!/^[A-Z0-9]{3,20}$/.test(order.symbol)) errors.push('symbol is invalid');
  if (!['bybit', 'bitget'].includes(order.exchange)) errors.push('exchange must be bybit or bitget');
  if (!['LONG', 'SHORT'].includes(order.side)) errors.push('side must be LONG or SHORT');
  if (!Number.isFinite(order.capitalUsd) || order.capitalUsd < limits.minCapitalUsd) errors.push(`capitalUsd must be >= ${limits.minCapitalUsd}`);
  if (order.capitalUsd > limits.maxCapitalUsd) errors.push(`capitalUsd exceeds cap ${limits.maxCapitalUsd}`);
  if (!Number.isInteger(order.leverage) || order.leverage < 1 || order.leverage > limits.maxLeverage) errors.push(`leverage must be an integer 1-${limits.maxLeverage}`);
  if (!(order.slPercent > 0) || order.slPercent > limits.maxSlPercent) errors.push(`slPercent must be >0 and <= ${limits.maxSlPercent}`);
  if (!(order.tpPercent > 0)) errors.push('tpPercent must be > 0');
  if (order.slPercent > 0 && order.tpPercent / order.slPercent < limits.minRewardToRisk) errors.push(`reward-to-risk must be >= ${limits.minRewardToRisk}`);
  if (isWeekendUtc(now)) errors.push('weekend guard: no auto-execution on Saturday/Sunday');
  return { ok: errors.length === 0, errors, order };
}
