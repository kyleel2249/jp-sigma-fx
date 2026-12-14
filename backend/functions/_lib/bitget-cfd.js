import { bitgetHeaders } from './sign.js';
import { bitgetFetch, classifyBitgetFailure } from './bitget-net.js';
const HOSTS=new Set(['api.bitget.com','capi.bitget.com']);
// Every active ISO 4217 fiat currency (plus offshore CNH). Metals (XAU, XAG, XPT, XPD), SDR and test codes are not
// forex, so they are deliberately absent. The list is complete so that no Bitget forex CFD is hidden for using a
// currency a shorter hand-picked list did not anticipate.
export const FX_CURRENCIES=new Set(('AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD '+
 'CAD CDF CHF CLP CNH CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD '+
 'HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD '+
 'MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR '+
 'RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS '+
 'UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG ZWL').split(' '));
const INTERVAL_MS={'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000};
export function bitgetCfdBase(env={}) { try { const u=new URL(env.BITGET_BASE_URL||'https://api.bitget.com'); return u.protocol==='https:'&&HOSTS.has(u.hostname)?u.origin:null; } catch { return null; } }
/** Bitget's symbol without the account-mode suffix (.s zero-fee, .pro, none for ECN, or any future short suffix). */
export function cfdSymbolCategory(x) { return String(x?.symbolCategory||x?.symbol||'').trim().toUpperCase().replace(/\.[A-Z0-9]{1,6}$/,''); }
export function isForexCfdInstrument(x) {
 const s=cfdSymbolCategory(x);
 if(!/^[A-Z]{6}$/.test(s)||s.slice(0,3)===s.slice(3)||!FX_CURRENCIES.has(s.slice(0,3))||!FX_CURRENCIES.has(s.slice(3)))return false;
 // When Bitget states the instrument's base/quote currencies, they must agree with the name (guards against a
 // non-forex product whose 6-letter name happens to combine two currency codes).
 const base=String(x?.currency||'').trim().toUpperCase(),quote=String(x?.priceCurrency||'').trim().toUpperCase();
 return (!base||base===s.slice(0,3))&&(!quote||quote===s.slice(3));
}
/** Bitget `enable`: 0=disabled, 1=close-only, 2=trading enabled. Anything else is reported as unknown. */
export function cfdTradingState(x) { const state=String(x?.enable??x?.status??'').trim().toLowerCase();
 if(['2','true','enabled','normal'].includes(state))return 'enabled';
 if(['1','close_only','closeonly','close-only','reduce_only'].includes(state))return 'close_only';
 if(['0','false','disabled','suspended'].includes(state))return 'disabled';
 return 'unknown'; }
export function isEnabledCfdInstrument(x) {
  // Only trading-enabled instruments may receive new orders. Unknown explicit states fail closed.
  return cfdTradingState(x)==='enabled'; }
export function normaliseCfdInstrument(x) {
 const n=v=>Number.isFinite(Number(v))?Number(v):null, symbol=String(x?.symbol||'').trim();
 return {symbol,symbolCategory:cfdSymbolCategory(x),digits:n(x?.digits),spread:n(x?.spread),
 contractSize:n(x?.contractSize),marginCurrency:x?.marginCurrency||null,profitCurrency:x?.profitCurrency||null,stopLevel:n(x?.stopLevel),
 leverage:n(x?.leverage),tradeTime:x?.tradeTime||null,commissionType:x?.commissionType||null,commissionRate:n(x?.commissionRate),
 enable:x?.enable??null,marginPercent:n(x?.marginPercent),initialMarginRateBuy:n(x?.initialMarginRateBuy),initialMarginRateSell:n(x?.initialMarginRateSell),
 marginUsdRate:n(x?.marginUsdRate),exchangeRate:n(x?.exchangeRate),minVolume:n(x?.minVolume),maxVolume:n(x?.maxVolume),
 stepVolume:n(x?.stepVolume),tickSize:n(x?.tickSize),tickValue:n(x?.tickValue),onlineTime:n(x?.onlineTime),currentTimezone:x?.currentTimezone||null};
}
/**
 * One row of the app's forex CFD list. Every forex CFD in the account catalogue is listed, including close-only,
 * disabled or incompletely described instruments, so nothing is silently hidden; `tradable` says whether new
 * orders may be sent, and `note` says why not. Order routes still accept only enabled instruments.
 */
export function cfdListingRow(x) {
 const row=normaliseCfdInstrument(x),tradingState=cfdTradingState(x);
 const lotRules=row.minVolume>0&&row.stepVolume>0&&row.tickSize>0&&(row.maxVolume??0)>=row.minVolume;
 const tradable=tradingState==='enabled'&&lotRules&&!!row.symbol;
 const note=tradable?null:tradingState==='close_only'?'Close-only on Bitget: existing positions can be closed, no new entries.'
  :tradingState==='disabled'?'Trading disabled on Bitget.':tradingState==='unknown'?'Bitget did not report a trading status; no new entries.'
  :'Bitget did not supply complete lot and price rules; no new entries.';
 return {...row,base:row.symbolCategory.slice(0,3),quote:row.symbolCategory.slice(3),tradingState,tradable,note};
}
export function normaliseCfdTicker(x) { const bid=Number(x?.bid1),ask=Number(x?.ask1),quoteTime=Number(x?.quoteTime); if(!(bid>0&&ask>=bid&&quoteTime>0))return null; return {symbol:String(x.symbol||'').trim(),bid,ask,mid:(bid+ask)/2,spread:ask-bid,spreadBps:(ask-bid)/((ask+bid)/2)*10000,quoteTime}; }
export function floorCfdVolume(v,s) { if(!(v>0&&s>0))return 0; const d=Math.max(0,(String(s).split('.')[1]||'').length); return Number((Math.floor(v/s+1e-10)*s).toFixed(d)); }
export function cfdRiskPlan({instrument:i,ticker:t,account:a,side,capitalUsd,tpPercent,slPercent,maxRiskPercent=1,maxMarginFraction=.2,allowMinLot=false}) {
 const errors=[],long=String(side).toUpperCase()==='LONG',direction=long?1:-1,price=long?t?.ask:t?.bid;
 const balance=Number(a?.balance),free=Number(a?.marginFree),step=Number(i?.stepVolume),min=Number(i?.minVolume),max=Number(i?.maxVolume);
 const contract=Number(i?.contractSize),tick=Number(i?.tickSize),tickValue=Number(i?.tickValue),rate=Number(long?i?.initialMarginRateBuy:i?.initialMarginRateSell);
 const conversion=Number(i?.exchangeRate),marginConversion=Number(i?.marginUsdRate),digits=Number(i?.digits),lev=Math.min(Number(i?.leverage),Number(a?.leverage)),capital=Number(capitalUsd),tp=Number(tpPercent),sl=Number(slPercent);
 if(!['LONG','SHORT'].includes(String(side).toUpperCase()))errors.push('invalid_side');
 if(!(price>0&&balance>0&&free>0))errors.push('account_or_quote_unavailable');
 if(!(step>0&&min>0&&max>=min&&contract>0&&tick>0&&tickValue>0&&conversion>0&&marginConversion>0&&rate>0))errors.push('instrument_risk_metadata_incomplete');
 if(!Number.isInteger(digits)||digits<0||digits>10||!(lev>0))errors.push('instrument_precision_or_leverage_invalid');
 if(!(capital>0&&capital<=balance))errors.push('capital_exceeds_cfd_balance');
 if(!(sl>0&&sl<=2)||!(tp>=sl*1.5&&tp<=10))errors.push('invalid_stop_or_reward_to_risk');
 if(errors.length)return {ok:false,errors};
 const stop=price*(1-direction*sl/100),target=price*(1+direction*tp/100),distance=Math.abs(price-stop),minStop=Number(i.stopLevel||0)/10**digits;
 if(!(distance>=minStop)||!(stop>0))return {ok:false,errors:['stop_distance_below_exchange_minimum']};
 const configuredRisk=Number(maxRiskPercent),riskPercent=Number.isFinite(configuredRisk)?Math.min(Math.max(configuredRisk,0),1):1;
 const riskBudget=Math.min(capital,balance)*riskPercent/100,lossPerUnit=distance/tick*tickValue*conversion;
 if(!(lossPerUnit>0&&Number.isFinite(lossPerUnit)))return {ok:false,errors:['risk_per_lot_unavailable']};
 const sized=floorCfdVolume(riskBudget/lossPerUnit,step);
 // The margin ceiling below still applies to a raised order; estimatedRiskUsd reports what it really risks.
 const raisedToMinLot=allowMinLot===true&&riskBudget>0&&sized<min,qty=raisedToMinLot?min:sized;
 if(!(qty>=min&&qty<=max))return {ok:false,errors:['risk_sized_volume_outside_instrument_limits']};
 const notionalUsd=qty*contract*price*conversion,marginRequired=qty*contract*marginConversion*rate;
 if(!(marginRequired>0&&marginRequired<=free*maxMarginFraction))return {ok:false,errors:['required_margin_exceeds_cfd_allocation'],marginRequired,freeMargin:free};
 const round=v=>Number((Math.round(v/tick)*tick).toFixed(digits)).toFixed(digits),stopLoss=round(stop),takeProfit=round(target);
 if(long?!(Number(stopLoss)<price&&Number(takeProfit)>price):!(Number(stopLoss)>price&&Number(takeProfit)<price))return {ok:false,errors:['protective_prices_invalid_after_tick_rounding']};
 return {ok:true,qty:qty.toFixed(Math.max(0,(String(step).split('.')[1]||'').length)),entryPrice:price,stopLoss,takeProfit,riskBudgetUsd:riskBudget,estimatedRiskUsd:qty*lossPerUnit,marginRequiredUsd:marginRequired,notionalUsd,leverage:lev,raisedToMinLot};
}
export async function bitgetCfdRequest(env,path,{method='GET',body='',fetchImpl=fetch}={}) {
 const base=bitgetCfdBase(env),apiKey=String(env.BITGET_API_KEY||'').trim(),apiSecret=String(env.BITGET_SECRET_KEY||'').trim(),passphrase=String(env.BITGET_API_PASSPHRASE||'').trim();
 if(!base||!apiKey||!apiSecret||!passphrase)return {ok:false,status:503,error:'bitget_cfd_credentials_or_host_not_configured'};
 const verb=method.toUpperCase(),headers=await bitgetHeaders({apiKey,apiSecret,passphrase,method:verb,requestPath:path,body});
 let response; try { response=await bitgetFetch(base+path,{method:verb,headers,...(verb==='GET'?{}:{body,headers:{...headers,'content-type':'application/json'}})},{fetchImpl,retries:verb==='GET'?2:0,timeoutMs:9000}); }
 catch { return {ok:false,status:503,error:verb==='GET'?'bitget_cfd_read_unreachable':'bitget_cfd_write_outcome_unknown'}; }
 const payload=await response.json().catch(()=>null);
 if(!response.ok||payload?.code!=='00000') {
  const blocked=response.status===403&&String(payload?.cloudflare||'').toLowerCase()==='block';
  const failure=classifyBitgetFailure({httpStatus:response.status,code:payload?.code,contentType:response.headers?.get?.('content-type')});
  // A non-GET request may have reached Bitget before an upstream 5xx/408 response.
  // Never label that outcome as a definite rejection: callers must reconcile by order history
  // and must not resubmit with a new client order ID.
  if(verb!=='GET'&&(response.status===408||response.status>=500)) {
   return {ok:false,status:503,error:'bitget_cfd_write_outcome_unknown',
    failure:failure||{reason:'write_response_ambiguous',action:'Reconcile the exchange order history before any retry.'}};
  }
  return {ok:false,status:blocked?503:(payload?.code==='40084'?403:(response.status||502)),
   error:blocked?'bitget_egress_blocked':payload?.code==='40084'?'bitget_cfd_uta_access_denied':`bitget_cfd_api_rejected:${String(payload?.code||response.status).slice(0,40)}`,failure};
 }
 return {ok:true,payload};
}
const candleCache=new Map();
export async function getBitgetCfdCandles(env,symbol,interval,limit=400,now=Date.now(),{fetchImpl=fetch,cache=true}={}) {
 const cacheKey=symbol+'|'+interval+'|'+Math.min(Math.max(Number(limit)||400,1),500);
 const cached=cache?candleCache.get(cacheKey):null,ttl=interval==='1m'?15000:interval==='5m'?30000:60000;
 if(cached&&now>=cached.at&&now-cached.at<ttl)return cached.value;
 const src=interval==='5m'?'1m':interval;if(!INTERVAL_MS[interval]||!['1m','15m','1h','4h','1d'].includes(src))return {ok:false,error:'unsupported_cfd_interval'};
 const wanted=Math.min(Math.max(Number(limit)||400,1),500),needed=interval==='5m'?wanted*5:wanted,rows=[];let end=now,pages=0;
 while(rows.length<needed&&pages<Math.ceil(needed/100)+1) {
  const q=new URLSearchParams({symbol,interval:src,side:'buy',endTime:String(end),limit:'100'}),path='/api/v3/cfd/market/history-candlestick?'+q;
  const result=await bitgetCfdRequest(env,path,{fetchImpl});if(!result.ok)return result;
  const page=Array.isArray(result.payload?.data)?result.payload.data:[ ];if(!page.length)break;
  const parsed=page.map(r=>({t:Number(r?.[0]),o:Number(r?.[1]),h:Number(r?.[2]),l:Number(r?.[3]),c:Number(r?.[4]),v:0}))
   .filter(x=>Number.isFinite(x.t)&&[x.o,x.h,x.l,x.c].every(v=>Number.isFinite(v)&&v>0)&&x.h>=Math.max(x.o,x.c,x.l)&&x.l<=Math.min(x.o,x.c,x.h));
  if(!parsed.length)break;rows.push(...parsed);const oldest=Math.min(...parsed.map(x=>x.t));if(!(oldest>0)||oldest>=end)break;end=oldest-1;pages++;if(page.length<100)break;
 }
 const step=INTERVAL_MS[src],closed=rows.filter(x=>x.t+step<=now).sort((a,b)=>a.t-b.t).filter((x,i,a)=>i===0||x.t>a[i-1].t);
 let candles=closed;
 if(interval==='5m') { const groups=new Map();for(const r of closed){const k=Math.floor(r.t/300000)*300000;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
  candles=[...groups.entries()].sort((a,b)=>a[0]-b[0]).flatMap(([t,g])=>{g.sort((a,b)=>a.t-b.t);return g.length===5&&g[4].t-g[0].t===240000?[{t,o:g[0].o,h:Math.max(...g.map(x=>x.h)),l:Math.min(...g.map(x=>x.l)),c:g[4].c,v:0}]:[];}); }
 candles=candles.slice(-wanted);const minBars=interval==='5m'?60:interval==='1h'?25:10;
 if(candles.length<minBars)return {ok:false,error:'insufficient_closed_cfd_candles',count:candles.length};
 const value={ok:true,symbol,interval,candles,provider:'bitget-cfd',lastBarAt:candles[candles.length-1].t};if(cache)candleCache.set(cacheKey,{at:now,value});return value;
}
