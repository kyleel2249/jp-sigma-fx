/**
 * Master switch for every stop-loss mechanism on the server: exchange-attached stops on entries, the trailing
 * profit-stop route, the position guardian and the simulated Demo stop-out. Off unless STOP_LOSS_ENABLED is exactly
 * "true", so take-profit is the only protective order the platform places. slPercent is still accepted on orders as
 * the risk distance used for sizing; it is never sent to the exchange while this is off.
 */
export function stopLossEnabled(env) {
  return String(env?.STOP_LOSS_ENABLED ?? '').trim().toLowerCase() === 'true';
}
