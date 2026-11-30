import { parseScaled } from "./demo.js";

export const DEFAULT_PERPETUAL_SYMBOLS = ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"] as const;
export const isSupportedPerpetualSymbol = (symbol: string): boolean => /^[A-Z0-9]{2,40}USDT$/.test(symbol);
const PERSIST_INTERVAL_MS = 30_000;
const MAX_EVENT_AGE_MS = 15_000;
interface FeedEnv { DB: D1Database }
interface Quote { venue: "BITGET"; symbol: string; price: unknown; bid: unknown; ask: unknown; eventMs: number }

export class MarketFeedCoordinator {
  private socket: WebSocket | undefined;
  private lastPersisted = new Map<string, number>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private activeSymbols: string[] = [...DEFAULT_PERPETUAL_SYMBOLS];

  constructor(private state: DurableObjectState, private env: FeedEnv) {}

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/ensure") return Response.json({ error: "not_found" }, { status: 404 });
    const selected = await this.env.DB.prepare(
      "SELECT DISTINCT w.symbol FROM market_watchlist w JOIN market_instruments i ON i.venue=w.venue AND i.symbol=w.symbol WHERE w.enabled=1 AND w.venue='BITGET' AND i.status='normal' ORDER BY w.symbol",
    ).all<{symbol:string}>();
    let next = selected.results.map(row=>row.symbol).filter(isSupportedPerpetualSymbol).slice(0,8);
    if (!next.length) {
      const active = await this.env.DB.prepare(
        "SELECT symbol FROM market_instruments WHERE venue='BITGET' AND status='normal' AND symbol IN ('BTCUSDT','SOPHUSDT','XAUTUSDT') ORDER BY CASE symbol WHEN 'BTCUSDT' THEN 1 WHEN 'SOPHUSDT' THEN 2 ELSE 3 END",
      ).all<{symbol:string}>();
      next = active.results.map(row=>row.symbol).slice(0,3);
      if (!next.length) next = [...DEFAULT_PERPETUAL_SYMBOLS];
    }
    if (this.activeSymbols.join(",") !== next.join(",")) {
      this.activeSymbols = next;
      if (this.socket) { const old=this.socket; this.socket=undefined; try { old.close(1000,"watchlist_changed"); } catch {} }
    }
    this.connectBitget();
    return Response.json({
      status:"ensure_requested", venues:["BITGET"], subscriptions:{BITGET:this.activeSymbols},
      persistenceIntervalMs:PERSIST_INTERVAL_MS, execution:"demo-only",
    });
  }

  private connectBitget() {
    if (this.socket && (this.socket.readyState===WebSocket.OPEN || this.socket.readyState===WebSocket.CONNECTING)) return;
    try {
      const ws = new WebSocket("wss://ws.bitget.com/v2/ws/public");
      this.socket=ws;
      ws.addEventListener("open",()=>{
        ws.send(JSON.stringify({op:"subscribe",args:this.activeSymbols.map(symbol=>({instType:"USDT-FUTURES",channel:"ticker",instId:symbol}))}));
        if(this.heartbeat)clearInterval(this.heartbeat);
        this.heartbeat=setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send("ping")},25_000);
      });
      ws.addEventListener("message",event=>{
        if(event.data==="pong")return;
        try{
          const message=JSON.parse(String(event.data)) as {arg?:{instId?:string;instType?:string;channel?:string};data?:Array<Record<string,unknown>>;ts?:string|number};
          const symbol=message.arg?.instId,d=message.data?.[0];
          if(message.arg?.instType!=="USDT-FUTURES"||message.arg?.channel!=="ticker"||!symbol||!d)return;
          this.accept({venue:"BITGET",symbol,price:d.lastPr,bid:d.bidPr,ask:d.askPr,eventMs:Number(message.ts)});
        }catch{/* Ignore malformed public feed messages. */}
      });
      ws.addEventListener("close",()=>{
        if(this.socket===ws)this.socket=undefined;
        if(this.heartbeat)clearInterval(this.heartbeat);
        this.heartbeat=undefined;
        this.scheduleReconnect();
      });
      ws.addEventListener("error",()=>{try{ws.close()}catch{/* close handler schedules recovery */}});
    }catch{this.scheduleReconnect()}
  }

  private scheduleReconnect(){
    if(this.retryTimer)return;
    this.retryTimer=setTimeout(()=>{this.retryTimer=undefined;this.connectBitget()},5_000);
  }

  private accept(quote:Quote){
    if(!this.activeSymbols.includes(quote.symbol))return;
    const now=Date.now();
    if(!Number.isFinite(quote.eventMs)||quote.eventMs<=0||now-quote.eventMs < -5_000||now-quote.eventMs>MAX_EVENT_AGE_MS)return;
    const key=quote.venue+":"+quote.symbol;
    if(now-(this.lastPersisted.get(key)??0)<PERSIST_INTERVAL_MS)return;
    let priceI:number,bidI:number|null=null,askI:number|null=null;
    try{
      priceI=parseScaled(quote.price,"price");
      if(quote.bid!==undefined&&quote.bid!==null&&String(quote.bid)!=="0")bidI=parseScaled(quote.bid,"bid");
      if(quote.ask!==undefined&&quote.ask!==null&&String(quote.ask)!=="0")askI=parseScaled(quote.ask,"ask");
    }catch{return}
    if(bidI!==null&&askI!==null&&askI<bidI)return;
    this.lastPersisted.set(key,now);
    const eventTime=new Date(quote.eventMs).toISOString();
    this.state.waitUntil(this.env.DB.prepare(
      "INSERT INTO market_ticks(provider,symbol,price_i,bid_i,ask_i,event_time) VALUES(?,?,?,?,?,?) ON CONFLICT(provider,symbol) DO UPDATE SET price_i=excluded.price_i,bid_i=excluded.bid_i,ask_i=excluded.ask_i,event_time=excluded.event_time,received_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    ).bind(quote.venue,quote.symbol,priceI,bidI,askI,eventTime).run().catch(()=>undefined));
  }
}
