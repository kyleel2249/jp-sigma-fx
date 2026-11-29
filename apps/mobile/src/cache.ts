// Pure offline-cache helpers (no storage imports) so the rules are unit-tested.
export interface CacheEntry<T>{savedAt:number;data:T}
export const MAX_CACHE_KEYS=24;
export const candleCacheKey=(venue:string,symbol:string,interval:string)=>'cache:candles:'+venue+':'+symbol+':'+interval;
export const snapshotCacheKey=(uid:string)=>'cache:snapshot:'+uid;

export const wrapCache=<T,>(data:T,now=Date.now()):CacheEntry<T>=>({savedAt:now,data});

export function parseCache<T>(raw:string|null,accept:(d:unknown)=>d is T):CacheEntry<T>|null{
  if(!raw)return null;
  try{
    const v=JSON.parse(raw) as {savedAt?:unknown;data?:unknown};
    return typeof v?.savedAt==='number'&&Number.isFinite(v.savedAt)&&accept(v.data)?{savedAt:v.savedAt,data:v.data}:null;
  }catch{return null}
}
export function ageLabel(ms:number):string{
  if(!Number.isFinite(ms)||ms<45_000)return 'just now';
  const m=Math.round(ms/60_000);
  if(m<60)return m+'m ago';
  const h=Math.round(m/60);
  if(h<48)return h+'h ago';
  return Math.round(h/24)+'d ago';
}
export const isStale=(entry:{savedAt:number},now:number,maxAgeMs:number):boolean=>now-entry.savedAt>maxAgeMs;

/** Keeps an LRU index of cache keys; returns the new index and the keys to evict from storage. */
export function touchIndex(index:string[],key:string,max=MAX_CACHE_KEYS):{index:string[];evict:string[]}{
  const next=[key,...index.filter(k=>k!==key)];
  return{index:next.slice(0,max),evict:next.slice(max)};
}
export const isCandleArray=(d:unknown):d is Array<{time:number;open:number;high:number;low:number;close:number;volume:number}>=>
  Array.isArray(d)&&d.length>=2&&d.every(c=>c&&typeof c==='object'&&['time','open','high','low','close','volume'].every(k=>Number.isFinite((c as Record<string,unknown>)[k])));
