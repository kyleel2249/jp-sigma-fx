import { parseScaled } from "./demo.js";

export const SUPPORTED_PERPETUAL_SYMBOLS = ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"] as const;
const SYMBOLS = new Set<string>(SUPPORTED_PERPETUAL_SYMBOLS);
export const isSupportedPerpetualSymbol = (symbol: string): boolean => SYMBOLS.has(symbol);
const PERSIST_INTERVAL_MS = 8_000;
const MAX_EVENT_AGE_MS = 15_000;

interface FeedEnv { DB: D1Database }
interface Quote {
  venue: "BINANCE" | "BITGET";
  symbol: string;
  price: unknown;
  bid: unknown;
  ask: unknown;
  eventMs: number;
}

export class MarketFeedCoordinator {
  private sockets = new Map<string, WebSocket>();
  private lastPersisted = new Map<string, number>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private bitgetHeartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(private state: DurableObjectState, private env: FeedEnv) {}

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/ensure") return Response.json({ error: "not_found" }, { status: 404 });
    this.connectBinance();
    this.connectBitget();
    return Response.json({
      status: "ensure_requested",
      venues: ["BINANCE", "BITGET"],
      symbols: [...SYMBOLS],
      execution: "demo-only",
    });
  }

  private connectBinance() {
    if (this.isOpen("BINANCE")) return;
    try {
      const streams = [...SYMBOLS].map((symbol) => `${symbol.toLowerCase()}@ticker`).join("/");
      const ws = new WebSocket(`wss://fstream.binance.com/market/stream?streams=${streams}`);
      this.sockets.set("BINANCE", ws);
      ws.addEventListener("message", (event) => {
        try {
          const wrapper = JSON.parse(String(event.data)) as { data?: Record<string, unknown> };
          const d = wrapper.data;
          if (!d || d.e !== "24hrTicker" || typeof d.s !== "string") return;
          this.accept({
            venue: "BINANCE",
            symbol: d.s,
            price: d.c,
            bid: d.b,
            ask: d.a,
            eventMs: Number(d.E),
          });
        } catch { /* Ignore malformed public feed messages. */ }
      });
      ws.addEventListener("close", () => {
        if (this.sockets.get("BINANCE") === ws) this.sockets.delete("BINANCE");
        this.scheduleReconnect("BINANCE");
      });
      ws.addEventListener("error", () => {
        try { ws.close(); } catch { /* The close handler schedules recovery. */ }
      });
    } catch {
      this.scheduleReconnect("BINANCE");
    }
  }

  private connectBitget() {
    if (this.isOpen("BITGET")) return;
    try {
      const ws = new WebSocket("wss://ws.bitget.com/v2/ws/public");
      this.sockets.set("BITGET", ws);
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({
          op: "subscribe",
          args: [...SYMBOLS].map((symbol) => ({
            instType: "USDT-FUTURES",
            channel: "ticker",
            instId: symbol,
          })),
        }));
        if (this.bitgetHeartbeat) clearInterval(this.bitgetHeartbeat);
        this.bitgetHeartbeat = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send("ping");
        }, 25_000);
      });
      ws.addEventListener("message", (event) => {
        if (event.data === "pong") return;
        try {
          const message = JSON.parse(String(event.data)) as {
            arg?: { instId?: string; instType?: string; channel?: string };
            data?: Array<Record<string, unknown>>;
            ts?: string | number;
          };
          const symbol = message.arg?.instId;
          const d = message.data?.[0];
          if (message.arg?.instType !== "USDT-FUTURES" || message.arg?.channel !== "ticker" || !symbol || !d) return;
          this.accept({
            venue: "BITGET",
            symbol,
            price: d.lastPr,
            bid: d.bidPr,
            ask: d.askPr,
            eventMs: Number(message.ts),
          });
        } catch { /* Ignore malformed public feed messages. */ }
      });
      ws.addEventListener("close", () => {
        if (this.bitgetHeartbeat) clearInterval(this.bitgetHeartbeat);
        this.bitgetHeartbeat = undefined;
        if (this.sockets.get("BITGET") === ws) this.sockets.delete("BITGET");
        this.scheduleReconnect("BITGET");
      });
      ws.addEventListener("error", () => {
        try { ws.close(); } catch { /* The close handler schedules recovery. */ }
      });
    } catch {
      this.scheduleReconnect("BITGET");
    }
  }

  private isOpen(venue: string): boolean {
    const ws = this.sockets.get(venue);
    return !!ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
  }

  private scheduleReconnect(venue: string) {
    if (this.retryTimers.has(venue)) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(venue);
      if (venue === "BINANCE") this.connectBinance();
      else this.connectBitget();
    }, 5_000);
    this.retryTimers.set(venue, timer);
  }

  private accept(quote: Quote) {
    if (!SYMBOLS.has(quote.symbol)) return;
    const now = Date.now();
    if (!Number.isFinite(quote.eventMs) || quote.eventMs <= 0 ||
        now - quote.eventMs < -5_000 || now - quote.eventMs > MAX_EVENT_AGE_MS) return;
    const key = `${quote.venue}:${quote.symbol}`;
    if (now - (this.lastPersisted.get(key) ?? 0) < PERSIST_INTERVAL_MS) return;

    let priceI: number;
    let bidI: number | null = null;
    let askI: number | null = null;
    try {
      priceI = parseScaled(quote.price, "price");
      if (quote.bid !== undefined && quote.bid !== null && String(quote.bid) !== "0") bidI = parseScaled(quote.bid, "bid");
      if (quote.ask !== undefined && quote.ask !== null && String(quote.ask) !== "0") askI = parseScaled(quote.ask, "ask");
    } catch { return; }
    if (bidI !== null && askI !== null && askI < bidI) return;

    this.lastPersisted.set(key, now);
    const eventTime = new Date(quote.eventMs).toISOString();
    this.state.waitUntil(
      this.env.DB.prepare(
        "INSERT INTO market_ticks(provider,symbol,price_i,bid_i,ask_i,event_time) VALUES(?,?,?,?,?,?) ON CONFLICT(provider,symbol) DO UPDATE SET price_i=excluded.price_i,bid_i=excluded.bid_i,ask_i=excluded.ask_i,event_time=excluded.event_time,received_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
      ).bind(quote.venue, quote.symbol, priceI, bidI, askI, eventTime).run()
        .catch(() => undefined),
    );
  }
}
