import { parseScaled } from "./demo.js";

export const DEFAULT_PERPETUAL_SYMBOLS = ["XAUTUSDT", "BTCUSDT", "SOPHUSDT"] as const;
export const isSupportedPerpetualSymbol = (symbol: string): boolean => /^[A-Z0-9]{2,40}USDT$/.test(symbol);
const PERSIST_INTERVAL_MS = 30_000;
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
  private activeSymbols: Record<"BINANCE" | "BITGET", string[]> = {
    BINANCE: [...DEFAULT_PERPETUAL_SYMBOLS], BITGET: [...DEFAULT_PERPETUAL_SYMBOLS],
  };

  constructor(private state: DurableObjectState, private env: FeedEnv) {}

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/ensure") return Response.json({ error: "not_found" }, { status: 404 });
    const selected = await this.env.DB.prepare(
      "SELECT DISTINCT w.venue,w.symbol FROM market_watchlist w JOIN market_instruments i ON i.venue=w.venue AND i.symbol=w.symbol WHERE w.enabled=1 AND ((w.venue='BINANCE' AND i.status='TRADING') OR (w.venue='BITGET' AND i.status='normal')) ORDER BY w.venue,w.symbol",
    ).all<{ venue: string; symbol: string }>();
    const next: Record<"BINANCE" | "BITGET", string[]> = { BINANCE: [], BITGET: [] };
    for (const row of selected.results) {
      if ((row.venue === "BINANCE" || row.venue === "BITGET") && isSupportedPerpetualSymbol(row.symbol) &&
          next[row.venue].length < 8) next[row.venue].push(row.symbol);
    }
    for (const venue of ["BINANCE", "BITGET"] as const) {
      if (next[venue].length === 0) {
        const active = await this.env.DB.prepare(
          "SELECT symbol FROM market_instruments WHERE venue=? AND ((venue='BINANCE' AND status='TRADING') OR (venue='BITGET' AND status='normal')) AND symbol IN ('BTCUSDT','SOPHUSDT','XAUTUSDT') ORDER BY CASE symbol WHEN 'BTCUSDT' THEN 1 WHEN 'SOPHUSDT' THEN 2 ELSE 3 END",
        ).bind(venue).all<{symbol:string}>();
        next[venue] = active.results.map((row) => row.symbol).slice(0,3);
        if (next[venue].length === 0) next[venue] = [...DEFAULT_PERPETUAL_SYMBOLS];
      }
    }
    for (const venue of ["BINANCE", "BITGET"] as const) {
      const before = this.activeSymbols[venue].join(",");
      const after = next[venue].join(",");
      if (before !== after) {
        this.activeSymbols[venue] = next[venue];
        const oldSocket = this.sockets.get(venue);
        if (oldSocket) { this.sockets.delete(venue); try { oldSocket.close(1000, "watchlist_changed"); } catch {} }
      }
    }
    this.connectBinance();
    this.connectBitget();
    return Response.json({
      status: "ensure_requested", venues: ["BINANCE", "BITGET"],
      subscriptions: { BINANCE: this.activeSymbols.BINANCE, BITGET: this.activeSymbols.BITGET },
      persistenceIntervalMs: PERSIST_INTERVAL_MS, execution: "demo-only",
    });
  }

  private connectBinance() {
    if (this.isOpen("BINANCE")) return;
    try {
      const streams = this.activeSymbols.BINANCE.map((symbol) => `${symbol.toLowerCase()}@ticker`).join("/");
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
          args: this.activeSymbols.BITGET.map((symbol) => ({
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
        if (this.sockets.get("BITGET") === ws) {
          if (this.bitgetHeartbeat) clearInterval(this.bitgetHeartbeat);
          this.bitgetHeartbeat = undefined;
          this.sockets.delete("BITGET");
          this.scheduleReconnect("BITGET");
        }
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
    if (!this.activeSymbols[quote.venue].includes(quote.symbol)) return;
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
