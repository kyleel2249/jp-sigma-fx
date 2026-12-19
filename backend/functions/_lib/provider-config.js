// Non-secret deployment settings shared by backend handlers. Price and candle data are Bitget-only.
const has=value=>typeof value==='string'?value.trim().length>0:Boolean(value);
const number=(value,fallback)=>Number.isFinite(Number(value))&&String(value??'').trim()!==''?Number(value):fallback;
export function normalizeEnv(env){return env;}
export function providerStatus(env={}){return{finnhub:has(env.FINNHUB_API_KEY),fred:has(env.FRED_API_KEY),newsApi:has(env.NEWS_API_KEY),coinMarketCal:has(env.COINMARKETCAL_API_KEY),tradingEconomics:has(env.TRADING_ECONOMICS_API_KEY),alpaca:has(env.ALPACA_API_KEY)&&has(env.ALPACA_SECRET_KEY),quiver:has(env.QUIVER_API_KEY),liquid:has(env.LIQUID_API_KEY),forexFactory:true,financialJuice:true,marketData:'bitget_usdt_futures'};}
export function dataSettings(env={}){return{maxAgeSeconds:number(env.DATA_MAX_AGE_SECONDS,300),requireFreshData:String(env.REQUIRE_FRESH_DATA_FOR_TRADING??'true').trim().toLowerCase()!=='false',timezone:String(env.DEFAULT_TIMEZONE||'UTC'),eventBlockMinutes:number(env.EVENT_BLOCK_MINUTES,30)};}
