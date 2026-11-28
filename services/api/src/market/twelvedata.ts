import WebSocket from 'ws';
import {requirePool} from '../db/pool.js';
export type MarketTick={symbol:string;price:number;timestamp:number;bid?:number;ask?:number;persisted?:boolean};
export class TwelveDataFeed{
 private socket?:WebSocket;private retry?:NodeJS.Timeout;private stopped=false;
 private latest=new Map<string,MarketTick>();
 private connected=false;private lastError:string|null=null;private retryMs=1000;
 constructor(private symbols:string[],private apiKey=process.env.TWELVEDATA_API_KEY??'',private onTick?:(tick:MarketTick)=>Promise<void>){}
 start(){
  if(!this.apiKey)throw new Error('TWELVEDATA_API_KEY is required for market data');
  this.stopped=false;this.connect();
 }
 private connect(){
  if(this.stopped)return;
  this.socket=new WebSocket('wss://ws.twelvedata.com/v1/quotes/price?apikey='+encodeURIComponent(this.apiKey));
  this.socket.on('open',()=>{this.connected=true;this.lastError=null;this.retryMs=1000;this.socket?.send(JSON.stringify({action:'subscribe',params:{symbols:this.symbols.join(',')}}))});
  this.socket.on('message',data=>{try{const raw=JSON.parse(data.toString());if(raw.event==='error'){this.lastError=String(raw.message??'provider_error')}if(raw.event==='price'&&raw.symbol&&Number(raw.price)>0){const tick:MarketTick={symbol:String(raw.symbol),price:Number(raw.price),timestamp:Number(raw.timestamp??Date.now()/1000)};this.latest.set(tick.symbol,tick);void this.persist(tick).then(saved=>{if(saved){const persisted={...tick,persisted:true};this.latest.set(tick.symbol,persisted);if(this.onTick)void this.onTick(persisted).catch(e=>console.error('Tick callback failed',e))}})}}catch(e){console.error('Market tick parse error',e)}});
  this.socket.on('error',e=>{this.lastError=e.message;console.error('Twelve Data socket error',e.message)});
  this.socket.on('close',()=>{this.connected=false;if(!this.stopped){const delay=this.retryMs;this.retryMs=Math.min(this.retryMs*2,30000);this.retry=setTimeout(()=>this.connect(),delay)}});
 }
 private async persist(t:MarketTick):Promise<boolean>{
  try{await requirePool().query('INSERT INTO market_ticks(provider,symbol,price,event_time) VALUES($1,$2,$3,to_timestamp($4))',['twelvedata',t.symbol,t.price,t.timestamp]);return true}
  catch(e){console.error('Market tick persistence failed',e);return false}
 }
 getSnapshot(){return [...this.latest.values()].map(t=>({...t,ageMs:Date.now()-t.timestamp*1000}))}
 getStatus(){return {connected:this.connected,lastError:this.lastError,symbols:this.symbols,lastTicks:this.getSnapshot()}}
 stop(){this.stopped=true;if(this.retry)clearTimeout(this.retry);this.socket?.close()}
}
