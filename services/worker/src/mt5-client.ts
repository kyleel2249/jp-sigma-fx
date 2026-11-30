// Signed client for the MetaTrader 5 bridge (services/mt5-bridge). The shared secret is never transmitted.
export interface Mt5Env { MT5_BRIDGE_URL?: string; MT5_BRIDGE_SECRET?: string }
export const MIN_BRIDGE_SECRET = 32;

export interface Mt5Account {
  login: number; server: string; company: string; currency: string; demo: boolean;
  balance: number; equity: number; profit: number; margin: number; marginFree: number; leverage: number;
  terminalConnected: boolean; algoTradingEnabled: boolean; tradingAllowed: boolean;
  serverUtcOffsetMinutes: number | null; limits: { maxVolume: number; maxRiskPct: number; maxPositions: number };
  unresolvedOrders: string[];
}
export interface Mt5Position {
  ticket: string; symbol: string; side: "BUY" | "SELL"; volume: number; openPrice: number; currentPrice: number;
  stopLoss: number | null; takeProfit: number | null; profit: number; openedAt: number; fromBot: boolean;
  digits: number; notional: number | null;
}
export interface Mt5Quote {
  symbol: string; side: "BUY" | "SELL"; price: number; stopLoss: number; takeProfit: number | null; digits: number;
  lossPerLot: number; marginPerLot: number; notionalPerLot: number; marginFree: number; spreadBps: number;
  tickAgeMs: number | null; volumeMin: number; volumeStep: number; volumeMax: number; netting: boolean;
}
export interface Mt5Stats { todayRealized: number; consecutiveLosses: number }
export interface Mt5Candles {
  symbol: string; interval: string; digits: number; bid: number | null; ask: number | null;
  tickAgeMs: number | null; timeCalibrated: boolean;
  candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>;
}
export interface Mt5OrderResult { clientOrderId: string; state: "FILLED" | "REJECTED" | "UNKNOWN" | "NOT_FOUND"; reason?: string; [k: string]: unknown }

export class Mt5Error extends Error {
  /** definitive = the bridge itself answered with a refusal, so nothing was executed by this request. */
  constructor(readonly code: string, message: string, readonly status: number, readonly definitive = false) { super(message); this.name = "Mt5Error"; }
}

/** Only an HTTPS origin is accepted (plain HTTP is allowed for local development on the same machine). */
export function bridgeOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
  return url.origin;
}
export const mt5Configured = (env: Mt5Env): boolean =>
  bridgeOrigin(env.MT5_BRIDGE_URL) !== null && (env.MT5_BRIDGE_SECRET?.length ?? 0) >= MIN_BRIDGE_SECRET;

const hex = (buffer: ArrayBuffer): string => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");

export async function signBridgeRequest(secret: string, method: string, target: string, timestamp: string, nonce: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(body)));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode([method.toUpperCase(), target, timestamp, nonce, digest].join("\n"))));
}

export async function bridgeRequest<T>(env: Mt5Env, method: "GET" | "POST", path: string, options: { query?: Record<string, string>; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const origin = bridgeOrigin(env.MT5_BRIDGE_URL);
  if (!origin || !mt5Configured(env)) throw new Mt5Error("MT5_NOT_CONFIGURED", "Set MT5_BRIDGE_URL and MT5_BRIDGE_SECRET.", 503, true);
  const url = new URL(path, origin);
  for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v);
  const body = options.body === undefined ? "" : JSON.stringify(options.body);
  const timestamp = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomUUID();
  const signature = await signBridgeRequest(env.MT5_BRIDGE_SECRET!, method, url.pathname + url.search, timestamp, nonce, body);
  let response: Response, data: unknown;
  try {
    response = await fetch(url.toString(), {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      headers: { "content-type": "application/json", "x-jps-timestamp": timestamp, "x-jps-nonce": nonce, "x-jps-signature": signature },
      ...(method === "POST" ? { body } : {}),
    });
    data = await response.json().catch(() => null);
  } catch {
    throw new Mt5Error("MT5_BRIDGE_UNREACHABLE", "The MT5 bridge did not respond. Check that the Windows computer, MetaTrader 5, the bridge and the tunnel are running.", 502);
  }
  const record = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  if (!response.ok) {
    const code = typeof record?.error === "string" ? record.error : null;
    if (response.status === 401) throw new Mt5Error("MT5_BRIDGE_AUTH_FAILED", "The bridge rejected the signature. Check that both secrets match and the computer clock is correct.", 502, code !== null);
    // Bridge refusals below 500 are final. 503 and unrecognised bodies (e.g. a tunnel error page) are not.
    throw new Mt5Error(code ?? "MT5_BRIDGE_ERROR", typeof record?.reason === "string" ? record.reason : "MT5 bridge error (" + response.status + ")",
      response.status >= 400 && response.status < 600 && code ? response.status : 502, code !== null && response.status < 500 && code !== "DUPLICATE_ORDER");
  }
  if (!record) throw new Mt5Error("MT5_BRIDGE_ERROR", "The bridge returned an unreadable response.", 502);
  return record as T;
}
