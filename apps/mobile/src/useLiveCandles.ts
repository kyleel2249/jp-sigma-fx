import {useCallback,useEffect,useRef,useState} from 'react';
import {candleCacheKey,isCandleArray} from './cache';
import {readCache,writeCache} from './storage';
import {BITGET_WS_URL,MAX_CANDLES,binanceStreamUrl,bitgetSubscribeMessage,isValidSymbol,mergeCandle,parseBinanceKline,parseBitgetMessage,toCandle,type ApiCandle,type Candle,type IntervalId,type Venue} from './chartMath';

export type FeedState='connecting'|'live'|'polling'|'error';
type Api=(path:string,method?:string,body?:unknown)=>Promise<any>;
export type ChartFeedSource='exchange'|'mt5';
export type Mt5ChartProvider='METAAPI'|'SELF_HOSTED';
export type ChartFeedSource='exchange'|'mt5';
export type Mt5ChartProvider='METAAPI'|'SELF_HOSTED';
const POLL_MS=15_000,WATCHDOG_MS=8_000,PING_MS=25_000;

/**
 * Candles = authenticated REST baseline (Worker) + direct public exchange WebSocket for the forming candle.
 * If the socket cannot deliver data (blocked region, outage) it falls back to REST polling and keeps retrying.
 */
export function useLiveCandles(api:Api,venue:Venue,symbol:string,interval:IntervalId,enabled=true,source:ChartFeedSource='exchange',mt5Provider:Mt5ChartProvider='METAAPI',mt5Symbol=symbol){
  const[candles,setCandles]=useState<Candle[]>([]);
  const[state,setState]=useState<FeedState>('connecting');
  const[error,setError]=useState('');
  const[updatedAt,setUpdatedAt]=useState<number|null>(null);
  const[nonce,setNonce]=useState(0);
  const[cachedAt,setCachedAt]=useState<number|null>(null);
  const lastSave=useRef(0);
  const apiRef=useRef(api);apiRef.current=api;
  const refresh=useCallback(()=>setNonce(n=>n+1),[]);

  useEffect(()=>{
    if(!enabled||(source==='exchange'&&!isValidSymbol(symbol))||(source==='mt5'&&!/^[A-Za-z0-9._#-]{3,24}$/.test(mt5Symbol)))return;
    let cancelled=false,retries=0;
    let socket:WebSocket|null=null;
    let pollTimer:ReturnType<typeof setInterval>|null=null,pingTimer:ReturnType<typeof setInterval>|null=null;
    let retryTimer:ReturnType<typeof setTimeout>|null=null,watchdog:ReturnType<typeof setTimeout>|null=null;
    setCandles([]);setState('connecting');setError('');setCachedAt(null);
    let fresh=false;
    if(source==='mt5'){
      const loadBrokerCandles=async():Promise<boolean>=>{
        try{
          const query='symbol='+encodeURIComponent(mt5Symbol)+'&timeframe='+encodeURIComponent(interval)+'&limit='+MAX_CANDLES+'&provider='+mt5Provider;
          const res=await apiRef.current('/v1/mt5/candles?'+query) as {candles?:Array<ApiCandle & {tickVolume?:number;volume?:number}>};
          if(cancelled)return false;
          const parsed=(res.candles??[]).map(c=>toCandle({...c,time:typeof c.time==='string'?Date.parse(c.time):c.time,volume:c.tickVolume??c.volume??0})).filter((v):v is Candle=>v!==null);
          if(parsed.length<2)throw new Error('MT5 returned fewer than two valid candles');
          fresh=true;setCachedAt(null);setCandles(parsed);setUpdatedAt(Date.now());setError('');setState('polling');return true;
        }catch(e){if(!cancelled){setError(e instanceof Error?e.message:'MT5 candle feed unavailable');setState('error')}return false}
      };
      void loadBrokerCandles();
      pollTimer=setInterval(()=>{void loadBrokerCandles()},2_000);
      return()=>{cancelled=true;if(pollTimer)clearInterval(pollTimer)};
    }
    if(source==='mt5'){
      const loadBrokerCandles=async():Promise<boolean>=>{
        try{
          const query='symbol='+encodeURIComponent(mt5Symbol)+'&timeframe='+encodeURIComponent(interval)+'&limit='+MAX_CANDLES+'&provider='+mt5Provider;
          const res=await apiRef.current('/v1/mt5/candles?'+query) as {candles?:Array<ApiCandle & {tickVolume?:number;volume?:number}>};
          if(cancelled)return false;
          const parsed=(res.candles??[]).map(c=>toCandle({...c,time:typeof c.time==='string'?Date.parse(c.time):c.time,volume:c.tickVolume??c.volume??0})).filter((v):v is Candle=>v!==null);
          if(parsed.length<2)throw new Error('MT5 returned fewer than two valid candles');
          fresh=true;setCachedAt(null);setCandles(parsed);setUpdatedAt(Date.now());setError('');setState('polling');return true;
        }catch(e){if(!cancelled){setError(e instanceof Error?e.message:'MT5 candle feed unavailable');setState('error')}return false}
      };
      void loadBrokerCandles();
      pollTimer=setInterval(()=>{void loadBrokerCandles()},2_000);
      return()=>{cancelled=true;if(pollTimer)clearInterval(pollTimer)};
    }
    // Show the last saved candles instantly (and when offline) until live data arrives.
    if(source==='exchange')void readCache(candleCacheKey(venue,symbol,interval),isCandleArray).then(entry=>{if(entry&&!cancelled&&!fresh){setCandles(entry.data);setCachedAt(entry.savedAt)}});

    const loadRest=async():Promise<boolean>=>{
      try{
        const res=await apiRef.current('/v1/market/candles?venue='+venue+'&symbol='+symbol+'&interval='+interval+'&limit='+MAX_CANDLES) as {candles?:ApiCandle[]};
        if(cancelled)return false;
        const parsed=(res.candles??[]).map(toCandle).filter((c):c is Candle=>c!==null);
        if(parsed.length<2)throw new Error('No candle data returned');
        fresh=true;setCachedAt(null);setCandles(parsed);setUpdatedAt(Date.now());setError('');
        return true;
      }catch(e){
        if(!cancelled)setError(e instanceof Error?e.message:'Candle feed unavailable');
        return false;
      }
    };
    const startPolling=()=>{
      if(pollTimer||cancelled)return;
      setState('polling');
      pollTimer=setInterval(()=>{void loadRest().then(ok=>{if(!cancelled)setState(ok?'polling':'error')})},POLL_MS);
    };
    const stopPolling=()=>{if(pollTimer){clearInterval(pollTimer);pollTimer=null}};
    const clearSocketTimers=()=>{if(pingTimer){clearInterval(pingTimer);pingTimer=null}if(watchdog){clearTimeout(watchdog);watchdog=null}};

    const connect=()=>{
      if(cancelled)return;
      let received=false;
      try{socket=new WebSocket(venue==='BINANCE'?binanceStreamUrl(symbol,interval):BITGET_WS_URL)}catch{startPolling();return}
      const ws=socket;
      watchdog=setTimeout(()=>{if(!received)startPolling()},WATCHDOG_MS);
      ws.onopen=()=>{
        if(venue==='BITGET'){
          ws.send(bitgetSubscribeMessage(symbol,interval));
          pingTimer=setInterval(()=>{try{ws.send('ping')}catch{/* closed */}},PING_MS);
        }
      };
      ws.onmessage=event=>{
        if(typeof event.data!=='string'||event.data==='pong')return;
        let msg:unknown;
        try{msg=JSON.parse(event.data)}catch{return}
        const incoming=venue==='BINANCE'?[parseBinanceKline(msg)].filter((c):c is Candle=>c!==null):parseBitgetMessage(msg,symbol,interval);
        if(!incoming.length)return;
        fresh=true;setCachedAt(null);
        if(!received){received=true;retries=0;stopPolling();setState('live');setError('')}
        setCandles(prev=>incoming.reduce((acc,c)=>mergeCandle(acc,c),prev));
        setUpdatedAt(Date.now());
      };
      ws.onerror=()=>{/* onclose handles recovery */};
      ws.onclose=()=>{
        clearSocketTimers();
        if(cancelled)return;
        startPolling();
        retries+=1;
        retryTimer=setTimeout(connect,Math.min(30_000,1000*2**Math.min(retries,5)));
      };
    };

    void loadRest();
    connect();
    return()=>{
      cancelled=true;
      stopPolling();clearSocketTimers();
      if(retryTimer)clearTimeout(retryTimer);
      if(socket){socket.onclose=null;socket.onmessage=null;try{socket.close()}catch{/* already closed */}}
    };
  },[venue,symbol,interval,enabled,nonce,source,mt5Provider,mt5Symbol]);

  // Persist fresh candles (at most every 15s) so the chart still has data offline.
  useEffect(()=>{
    if(source==='mt5'||cachedAt!==null||candles.length<2||Date.now()-lastSave.current<15_000)return;
    lastSave.current=Date.now();
    void writeCache(candleCacheKey(venue,symbol,interval),candles);
  },[candles,cachedAt,venue,symbol,interval,source]);

  return{candles,state,error,updatedAt,refresh,cachedAt};
}
