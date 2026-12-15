// Shared multi-source event intelligence for Oracle and Meridian.
// Provider credentials remain server-side Cloudflare bindings.
const FF_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const FJ_URL = "https://www.financialjuice.com/feed.ashx?xy=rss";
const CMC_URL = "https://api.coinmarketcal.com/v2/events";
const FINNHUB_URL = "https://finnhub.io/api/v1/calendar/economic";
import { persistEconomicReleaseVintages, economicRefreshDue } from './fx-data-governance.js';
const timeoutMs = 9000;
const num = (v,d=0) => Number.isFinite(Number(v)) ? Number(v) : d;
const iso = d => d.toISOString().slice(0,10);
async function request(url, init={}) {
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),timeoutMs);
  try {
    const r=await fetch(url,{...init,signal:controller.signal,headers:{accept:"application/json, application/rss+xml, application/xml, text/xml",...(init.headers||{})}});
    if(!r.ok) throw new Error("provider_http_"+r.status);
    return r;
  } finally { clearTimeout(timer); }
}
const currencyByCountry = { "UNITED STATES":"USD",US:"USD",USD:"USD","EURO AREA":"EUR",EU:"EUR",EUR:"EUR","UNITED KINGDOM":"GBP",UNITED_KINGDOM:"GBP",UK:"GBP",GB:"GBP",GBP:"GBP",JAPAN:"JPY",JP:"JPY",JPY:"JPY",CANADA:"CAD",CA:"CAD",CAD:"CAD",AUSTRALIA:"AUD",AU:"AUD",AUD:"AUD","NEW ZEALAND":"NZD",NEW_ZEALAND:"NZD",NZ:"NZD",NZD:"NZD",SWITZERLAND:"CHF",CH:"CHF",CHF:"CHF" };
function normalizeFf(row) {
  const country=String(row.country||"").trim(), impact=String(row.impact||"").toLowerCase();
  const time=row.date||row.datetime||null;
  const ts=time?Date.parse(time):NaN;
  if(!row.title||!Number.isFinite(ts)) return null;
  return {id:"ff:"+String(row.title)+":"+new Date(ts).toISOString(),title:String(row.title),country,currency:currencyByCountry[country.toUpperCase()]||"",importance:impact==="high"?3:impact==="medium"?2:impact==="low"?1:0,time:new Date(ts).toISOString(),actual:row.actual??null,forecast:row.forecast??null,previous:row.previous??null,source:"forex_factory"};
}
function decodeXml(s="") { return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))); }
function parseFinancialJuice(xml) {
  const out=[];
  for(const match of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const body=match[1], field=name=>decodeXml(body.match(new RegExp("<"+name+"[^>]*>([\\s\\S]*?)</"+name+">","i"))?.[1]||"").trim();
    const title=field("title").replace(/^FinancialJuice:\s*/i,""), url=field("link"), published=field("pubDate"), guid=field("guid");
    const time=published?Date.parse(published):NaN;
    if(!title) continue;
    out.push({id:guid||"fj:"+title+":"+published,title,url,publishedAt:Number.isFinite(time)?new Date(time).toISOString():null,description:field("description")||null,source:"financial_juice",impact:"unrated"});
  }
  return out.sort((a,b)=>Date.parse(b.publishedAt||0)-Date.parse(a.publishedAt||0)).slice(0,30);
}
function normalizeFinnhub(row) {
  const time=row.time||row.date||null, ts=time?Date.parse(time):NaN;
  if(!row.event||!Number.isFinite(ts)) return null;
  const impact=String(row.impact||"").toLowerCase();
  return {id:"fh:"+String(row.id||row.event+time),title:String(row.event),country:String(row.country||""),currency:row.country==="US"?"USD":"",importance:impact==="high"?3:impact==="medium"?2:1,time:new Date(ts).toISOString(),actual:row.actual??null,forecast:row.estimate??null,previous:row.prev??null,source:"finnhub"};
}
async function fetchForexFactory(now) {
  const r=await request(FF_URL,{headers:{accept:"application/json"}});
  const rows=await r.json();
  if(!Array.isArray(rows)) throw new Error("invalid_forex_factory_calendar_payload");
  const events=rows.map(normalizeFf).filter(Boolean).filter(e=>Date.parse(e.time)>=now.getTime()-3600000);
  return {status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current",source:"forex_factory"};
}
async function fetchFinnhub(env,now) {
  if(!env.FINNHUB_API_KEY) return {status:"not_configured",events:[],freshness:"unknown",source:"finnhub"};
  const from=iso(now),to=iso(new Date(now.getTime()+7*86400000));
  const url=FINNHUB_URL+"?"+new URLSearchParams({from,to,token:env.FINNHUB_API_KEY});
  const r=await request(url),payload=await r.json();
  if(!Array.isArray(payload.economicCalendar)) throw new Error(payload.error||"invalid_finnhub_calendar_payload");
  return {status:"ok",events:payload.economicCalendar.map(normalizeFinnhub).filter(Boolean),fetchedAt:new Date().toISOString(),freshness:"current",source:"finnhub"};
}
async function fetchCoinMarketCal(env,now) {
  if(!env.COINMARKETCAL_API_KEY) return {status:"not_configured",events:[],freshness:"unknown",source:"coinmarketcal"};
  const from=now.toISOString(),to=new Date(now.getTime()+7*86400000).toISOString();
  const url=CMC_URL+"?"+new URLSearchParams({from,to,sortBy:"date_asc",limit:"100"});
  const r=await request(url,{headers:{"x-api-key":env.COINMARKETCAL_API_KEY,accept:"application/json"}});
  const payload=await r.json();
  if(!Array.isArray(payload.data)) throw new Error("invalid_coinmarketcal_payload");
  const events=payload.data.map(e=>({id:"cmc:"+String(e.id),title:String(e.title||"Crypto event"),description:e.description||null,time:e.date||null,displayedDate:e.displayedDate||null,isEstimated:e.isEstimated===true,dateEnd:e.dateEnd||null,coins:Array.isArray(e.coins)?e.coins.map(c=>({slug:c.slug,symbol:c.symbol,name:c.name})):[],categories:Array.isArray(e.categories)?e.categories:[],impact:e.impact??null,impactSummary:e.impactSummary||null,url:e.url||null,sourceUrl:e.sourceUrl||null,source:"coinmarketcal"})).filter(e=>e.time&&Number.isFinite(Date.parse(e.time)));
  return {status:"ok",events,fetchedAt:new Date().toISOString(),freshness:"current",source:"coinmarketcal",cursor:payload.meta?.cursor||null};
}
async function fetchFinancialJuice() {
  const r=await request(FJ_URL,{headers:{accept:"application/rss+xml, application/xml, text/xml"}});
  return {status:"ok",items:parseFinancialJuice(await r.text()),fetchedAt:new Date().toISOString(),freshness:"current",source:"financial_juice"};
}
const cache=new Map(), lastGoodEconomicCalendar=new Map(), TTL=5*60_000, LAST_GOOD_CALENDAR_TTL=6*60*60_000;
export function resetEventCache() { cache.clear(); lastGoodEconomicCalendar.clear(); }
export async function fetchEventIntelligence(env,now=new Date()) {
  const credentialKey=[Boolean(env.FINNHUB_API_KEY),Boolean(env.COINMARKETCAL_API_KEY)].join(":");
  const key=[credentialKey,iso(now)].join(":");
  const old=cache.get(key);
  if(old) {
    const nextRelease=old.value?.economicEvents?.events?.map(e=>Date.parse(e.time)).filter(Number.isFinite).filter(t=>t>=Date.now()-30*60_000).sort((a,b)=>a-b)[0] ?? null;
    const due=economicRefreshDue({now:Date.now(),lastFetchAt:old.at,nextReleaseAt:nextRelease});
    if(!due.due) return {...old.value,cached:true};
  }
  const tasks=await Promise.allSettled([fetchForexFactory(now),fetchFinnhub(env,now),fetchCoinMarketCal(env,now),fetchFinancialJuice()]);
  const [ff,fh,cmc,fj]=tasks.map(x=>x.status==="fulfilled"?x.value:{status:"error",events:[],items:[],freshness:"unknown",error:String(x.reason?.message||x.reason)});
  const eventMap=new Map();
  for(const result of [ff,fh]) for(const event of result.events||[]) {
    const keyEvent=(event.title+"|"+event.time).toLowerCase();
    const prior=eventMap.get(keyEvent);
    if(!prior||event.importance>prior.importance) eventMap.set(keyEvent,event);
  }
  let economicEvents={provider:"forex_factory+finnhub",status:(ff.status==="ok"||fh.status==="ok")?"ok":"error",events:[...eventMap.values()].sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)),sources:{forexFactory:ff.status,finnhub:fh.status},sourceErrors:{...(ff.error?{forexFactory:ff.error}:{}),...(fh.error?{finnhub:fh.error}:{})},fetchedAt:new Date().toISOString(),freshness:(ff.status==="ok"||fh.status==="ok")?"current":"unknown"};
  if(economicEvents.status==="ok") {
    lastGoodEconomicCalendar.set(credentialKey,{at:Date.now(),value:economicEvents});
  } else {
    const prior=lastGoodEconomicCalendar.get(credentialKey);
    if(prior && Date.now()-prior.at<=LAST_GOOD_CALENDAR_TTL) {
      economicEvents={...prior.value,status:"stale",freshness:"stale",stale:true,lastGoodAt:new Date(prior.at).toISOString(),
        sourceErrors:economicEvents.sourceErrors,providerStatus:economicEvents.sources};
    }
  }
  const value={economicEvents,cryptoEvents:cmc,financialNews:fj,providerHealth:{forexFactory:ff.status,finnhub:fh.status,coinMarketCal:cmc.status,financialJuice:fj.status},fetchedAt:new Date().toISOString()};
  await persistEconomicReleaseVintages(env,economicEvents.events,Date.now()).catch(()=>0);
  if(cache.size>=50) cache.delete(cache.keys().next().value);
  cache.set(key,{at:Date.now(),value});
  return {...value,cached:false};
}
