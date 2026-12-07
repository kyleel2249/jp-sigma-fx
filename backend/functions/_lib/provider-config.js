// One place that knows which data providers are configured and how GitHub variables/secrets map onto runtime settings.
// Values are never returned: only booleans and non-secret settings.

// Names under which a key may have been saved. The canonical name is what the code reads.
const ALIASES = {
  TWELVE_DATA_API_KEY: ['TWELVE_DATA_API'],
};

/** Fills canonical names from their aliases so every handler sees one name. Safe on read-only bindings. */
export function normalizeEnv(env) {
  if (!env || typeof env !== 'object') return env;
  for (const [canonical, aliases] of Object.entries(ALIASES)) {
    if (env[canonical]) continue;
    const alias = aliases.find((name) => env[name]);
    if (alias) {
      try { env[canonical] = env[alias]; } catch { /* read-only bindings: the alias stays unused */ }
    }
  }
  return env;
}

const has = (value) => (typeof value === 'string' ? value.trim().length > 0 : Boolean(value));
const number = (value, fallback) => (Number.isFinite(Number(value)) && String(value ?? '').trim() !== '' ? Number(value) : fallback);

/** Which providers have credentials in this deployment. Keyless public feeds are reported as always available. */
export function providerStatus(env = {}) {
  return {
    twelveData: has(env.TWELVE_DATA_API_KEY || env.TWELVE_DATA_API),
    alphaVantage: has(env.ALPHAVANTAGE_API_KEY),
    finnhub: has(env.FINNHUB_API_KEY),
    fred: has(env.FRED_API_KEY),
    newsApi: has(env.NEWS_API_KEY),
    coinMarketCal: has(env.COINMARKETCAL_API_KEY),
    tradingEconomics: has(env.TRADING_ECONOMICS_API_KEY),
    alpaca: has(env.ALPACA_API_KEY) && has(env.ALPACA_SECRET_KEY),
    quiver: has(env.QUIVER_API_KEY),
    liquid: has(env.LIQUID_API_KEY),
    forexFactory: true,
    financialJuice: true,
  };
}

/** Non-secret data settings shared by every agent and bot. */
export function dataSettings(env = {}) {
  return {
    maxAgeSeconds: number(env.DATA_MAX_AGE_SECONDS, 300),
    requireFreshData: String(env.REQUIRE_FRESH_DATA_FOR_TRADING ?? 'true').trim().toLowerCase() !== 'false',
    timezone: String(env.DEFAULT_TIMEZONE || 'UTC'),
    eventBlockMinutes: number(env.EVENT_BLOCK_MINUTES, 30),
  };
}
