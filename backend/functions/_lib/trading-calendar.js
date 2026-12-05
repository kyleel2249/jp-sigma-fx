// Trading calendar. Weekdays are for live trading; weekends (Saturday and Sunday, UTC) are for strategy and trade review,
// repositioning, backtesting and forward testing (Demo) ahead of Monday. UTC equals Ghana time.
const DAY_MS = 86_400_000;

export function weekendResearchWindow(now = new Date()) {
  const day = now.getUTCDay();
  return day === 0 || day === 6;
}

/** Start of the next weekday trading window (Monday 00:00 UTC) when inside the weekend, otherwise null. */
export function nextLiveOpen(now = new Date()) {
  if (!weekendResearchWindow(now)) return null;
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysToMonday = now.getUTCDay() === 6 ? 2 : 1;
  return new Date(midnight + daysToMonday * DAY_MS);
}

export function tradingPhase(now = new Date()) {
  if (!weekendResearchWindow(now)) return { phase: 'weekday_trading', liveTradingAllowed: true, nextLiveOpenAt: null };
  return {
    phase: 'weekend_research',
    liveTradingAllowed: false,
    nextLiveOpenAt: nextLiveOpen(now).toISOString(),
    activities: ['strategy review', 'trade review', 'repositioning', 'backtesting', 'forward testing (Demo)'],
  };
}

export function weekendRejection(now = new Date()) {
  const phase = tradingPhase(now);
  return {
    ok: false,
    error: 'weekend_research_window',
    nextLiveOpenAt: phase.nextLiveOpenAt,
    message: 'Live entries are closed at weekends. Saturday and Sunday (UTC) are for reviews, backtesting and Demo forward testing; live trading resumes Monday 00:00 UTC.',
  };
}
