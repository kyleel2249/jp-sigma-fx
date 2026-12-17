// Builds the single intelligence payload the app's Oracle, Meridian and every other agent read from /api/intelligence.
// Each provider is isolated: one failing feed never removes the others.
import { marketIntelligence, eventBlockEnforcedFor } from './session-intelligence.js';
import { fetchEventIntelligence } from './event-intelligence.js';
import { fetchFredMacro, fetchNewsApi } from './macro-news-intelligence.js';
import { dataSettings, providerStatus } from './provider-config.js';

const settledValue = (result) => (result.status === 'fulfilled' ? result.value : null);

/** A scheduled USD release rated high impact inside the block window. Every currency pair reacts to US data. */
export function highImpactUsdEventNear(events, nowMs, blockMinutes) {
  return (events || []).some((e) => {
    const usd = String(e.currency || '').toUpperCase() === 'USD' || /^(US|UNITED STATES)$/i.test(String(e.country || ''));
    const t = Date.parse(e.time);
    return usd && Number(e.importance) >= 3 && Number.isFinite(t) && Math.abs(t - nowMs) <= blockMinutes * 60_000;
  });
}

export async function composeIntelligence(env, now = new Date(), requested = []) {
  const settings = dataSettings(env);
  const results = await Promise.allSettled([
    marketIntelligence(env, now, requested), fetchEventIntelligence(env, now), fetchFredMacro(env), fetchNewsApi(env, now),
  ]);
  const base = settledValue(results[0]) || {
    ok: true, asOf: now.toISOString(), economicEvents: { status: 'error', events: [] },
    correlatedMarkets: { instruments: [] }, oracleMarketContext: { status: 'unavailable' }, dataQuality: {},
  };
  const events = settledValue(results[1]);
  const macro = settledValue(results[2]) || { status: 'error', rows: [] };
  const news = settledValue(results[3]) || { status: 'error', items: [] };

  const economicEvents = events?.economicEvents?.status === 'ok' ? events.economicEvents : base.economicEvents;
  const blocked = economicEvents?.status === 'ok' &&
    highImpactUsdEventNear(economicEvents.events, now.getTime(), settings.eventBlockMinutes);

  const seen = new Set();
  const headlines = [...(events?.financialNews?.items || []), ...(news.items || [])]
    .filter((item) => { const key = String(item.title || '').toLowerCase(); if (!key || seen.has(key)) return false; seen.add(key); return true; })
    .sort((a, b) => Date.parse(b.publishedAt || 0) - Date.parse(a.publishedAt || 0))
    .slice(0, 40);
  const juice = events?.financialNews?.status || 'unavailable';
  const financialNews = {
    status: juice === 'ok' || news.status === 'ok' ? 'ok' : juice,
    items: headlines,
    sources: { financialJuice: juice, newsApi: news.status },
    fetchedAt: new Date().toISOString(),
  };

  const providers = providerStatus(env);
  return {
    ...base,
    economicEvents,
    cryptoEvents: events?.cryptoEvents || { status: 'unavailable', events: [] },
    financialNews,
    correlatedMarkets: {
      ...(base.correlatedMarkets || {}),
      instruments: [...(base.correlatedMarkets?.instruments || []), ...(macro.rows || [])],
      configuredProviders: { ...(base.correlatedMarkets?.configuredProviders || {}), fred: providers.fred, newsApi: providers.newsApi },
    },
    macro: { status: macro.status, rows: macro.rows || [], fetchedAt: macro.fetchedAt || null },
    highImpactEventNear: Boolean(blocked) || base.highImpactEventNear === true,
    highImpactEventBlocked: eventBlockEnforcedFor(env) && Boolean(blocked),
    providers,
    providerHealth: { ...(events?.providerHealth || {}), fred: macro.status, newsApi: news.status },
    settings,
    dataQuality: { ...(base.dataQuality || {}), events: economicEvents?.status || 'unknown', macro: macro.status, news: financialNews.status },
  };
}
