import {useCallback,useEffect,useRef,useState} from 'react';
import {AppState} from 'react-native';
import {applyMt5Update,isValidMt5Symbol,MT5_STALE_MS} from './mt5';
import {candleCacheKey,isCandleArray} from './cache';
import {readCache,writeCache} from './storage';
import {BITGET_WS_URL,MAX_CANDLES,binanceStreamUrl,bitgetSubscribeMessage,intervalMs,isValidSymbol,mergeCandle,parseBinanceKline,parseBitgetMessage,toCandle,type ApiCandle,type Candle,type ChartVenue,type IntervalId} from './chartMath';

export type FeedState='connecting'|'live'|'polling'|'idle'|'error';
export interface Mt5Quote{digits:number;bid:number|null;ask:number|null}
type Api=(path:string,method?:string,body?:unknown)=>Promise<any>;
const MT5_POLL_MS=2_000,MT5_IDLE_MS=10_000;
const POLL_MS=15_000,WATCHDOG_MS=8_000,PING_MS=25_000;

/**
 * Candles = authenticated REST baseline (Worker) + direct public exchange WebSocket for the forming candle.
 * If the socket cannot deliver data (blocked region, outage) it falls back to REST polling and keeps retrying.
 * MT5 candles come from the owner's terminal through the Worker, polled every 2s while the app is in the foreground.
 */
export function useLiveCandles(api:Api,venue:ChartVenue,symbol:string,interval:IntervalId,enabled=true){
  const[candles,setCandles]=useState<Candle[]>([]);
  const[state,setState]=useState<FeedState>('connecting');
  const[error,setError]=useState('');
  const[updatedAt,setUpdatedAt]=useState<number|null>(null);
  const[nonce,setNonce]=useState(0);
  const[cachedAt,setCachedAt]=useState<number|null>(null);
  const[quote,setQuote]=useState<Mt5Quote|null>(null);
  const lastSave=useRef(0);
  const apiRef=useRef(api);apiRef.current=api;
  const refresh=useCallback(()=>setNonce(n=>n+1),[]);

  useEffect(()=>{
    if(!enabled||!(venue==='MT5'?isValidMt5Symbol(symbol):isValidSymbol(symbol)))return;
    let cancelled=false,retries=0;
    let socket:WebSocket|null=null;
    let pollTimer:ReturnType<typeof setInterval>|null=null,pingTimer:ReturnType<typeof setInterval>|null=null;
    let retryTimer:ReturnType<typeof setTimeout>|null=null,watchdog:ReturnType<typeof setTimeout>|null=null;
    setCandles([]);setState('connecting');setError('');setCachedAt(null);setQuote(null);
    let fresh=false;
    // Show the last saved candles instantly (and when offline) until live data arrives.
    void readCache(candleCacheKey(venue,symbol,interval),isCandleArray).then(entry=>{if(entry&&!cancelled&&!fresh){setCandles(entry.data);setCachedAt(entry.savedAt)}});

    if(venue==='MT5'){
      let series:Candle[]=[],failures=0,calibrated:boolean|null=null;
      let timer:ReturnType<typeof setTimeout>|null=null;
      const tick=async()=>{
        if(cancelled)return;
        let wait=MT5_POLL_MS;
        if(AppState.currentState!=='background'){
          try{
            const limit=series.length?3:MAX_CANDLES;
            const res=await apiRef.current('/v1/mt5/candles?symbol='+encodeURIComponent(symbol)+'&interval='+interval+'&limit='+limit) as {candles?:ApiCandle[];digits:number;bid:number|null;ask:number|null;tickAgeMs:number|null;timeCalibrated:boolean};
            if(cancelled)return;
            const parsed=(res.candles??[]).map(toCandle).filter((c):c is Candle=>c!==null);
            if(!parsed.length)throw new Error('No candle data returned');
            const rebased=calibrated!==null&&calibrated!==res.timeCalibrated;
            calibrated=res.timeCalibrated;
            const next=limit===MAX_CANDLES?{candles:parsed,reload:false}:applyMt5Update(series,parsed,intervalMs(interval));
            if(next.reload||(rebased&&limit!==MAX_CANDLES)){series=[];wait=0}
            else{
              series=next.candles;failures=0;fresh=true;
              const stale=res.tickAgeMs===null||res.tickAgeMs>MT5_STALE_MS;
              if(stale)wait=MT5_IDLE_MS;
              setCandles(series);setQuote({digits:res.digits,bid:res.bid,ask:res.ask});setCachedAt(null);setUpdatedAt(Date.now());setError('');setState(stale?'idle':'live');
            }
          }catch(e){
            if(cancelled)return;
            failures+=1;wait=Math.min(30_000,MT5_POLL_MS*2**Math.min(failures,4));
            setError(e instanceof Error?e.message:'MT5 feed unavailable');setState('error');
          }
        }
        timer=setTimeout(()=>void tick(),wait);
      };
      void tick();
      return()=>{cancelled=true;if(timer)clearTimeout(timer)};
    }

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
  },[venue,symbol,interval,enabled,nonce]);

  // Persist fresh candles (at most every 15s) so the chart still has data offline.
  useEffect(()=>{
    if(cachedAt!==null||candles.length<2||Date.now()-lastSave.current<15_000)return;
    lastSave.current=Date.now();
    void writeCache(candleCacheKey(venue,symbol,interval),candles);
  },[candles,cachedAt,venue,symbol,interval]);

  return{candles,state,error,updatedAt,refresh,cachedAt,quote};
}
