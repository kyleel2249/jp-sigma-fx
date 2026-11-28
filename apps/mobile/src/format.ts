import type {LiveStatus} from './types';
export function summarizeSource(provider:string,category:string,data:unknown):string[]{
 const root=data as any;
 if(provider==='COINGECKO'){const coin=Object.values(root??{})[0] as any;return coin?[`USD price: ${Number(coin.usd).toLocaleString(undefined,{maximumFractionDigits:6})}`,...(Number.isFinite(Number(coin.usd_24h_change))?[`24h change: ${Number(coin.usd_24h_change).toFixed(2)}%`]:[])]:['No price fields returned'];}
 if(provider==='COINMARKETCAP'){const coin=Object.values(root?.data??{})[0] as any;const q=coin?.[0]?.quote?.USD??coin?.quote?.USD;return q?[`USD price: ${Number(q.price).toLocaleString(undefined,{maximumFractionDigits:6})}`,`24h change: ${Number(q.percent_change_24h).toFixed(2)}%`]:['No quote fields returned'];}
 if(provider==='FRED'){const rows=Array.isArray(root?.observations)?root.observations.slice(0,3):[];return rows.map((x:any)=>`${x.date}: ${x.value==='.'?'not published':x.value}%`);}
 if(provider==='ALPHAVANTAGE'&&category.includes('FX')){const series=Object.entries(root??{}).find(([k,v])=>k.includes('Time Series')&&v&&typeof v==='object')?.[1] as any;return Object.entries(series??{}).slice(0,3).map(([date,v]:any)=>`${date}: close ${v?.['4. close']??'—'}`);}
 const arrays:any[]=[];const walk=(v:any,depth=0)=>{if(depth>5||v==null)return;if(Array.isArray(v)){arrays.push(v);return;}if(typeof v==='object')for(const child of Object.values(v))walk(child,depth+1);};walk(root);
 const records=arrays.find(a=>a.length&&typeof a[0]==='object')??[];
 return records.slice(0,4).map((item:any)=>{const headline=item.headline??item.title??item.name??item.event_name??item.eventName??'Market update';const date=item.datetime??item.time_published??item.date??item.date_event??item.startDate;const summary=item.summary??item.description??item.content??'';const source=item.source??item.domain;return [String(headline).slice(0,150),date?String(date).slice(0,24):'',source?String(source).slice(0,45):'',summary?String(summary).slice(0,180):''].filter(Boolean).join(' · ');});
}
export function accountModeIsLive(status:LiveStatus|null){return status?.activeMode==='LIVE'}
// The API returns money/price/quantity as integers scaled by 1e10 (see monetaryScale in API responses).
export const SCALE=10_000_000_000;
export const scaled=(v:unknown,d=2)=>{const n=Number(v);return Number.isFinite(n)?(n/SCALE).toFixed(d):'—'};
export const trimScaled=(v:unknown)=>{const n=Number(v);return Number.isFinite(n)?(n/SCALE).toFixed(8).replace(/\.?0+$/,''):'—'};
