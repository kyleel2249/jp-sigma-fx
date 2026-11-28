export type ExchangeVenue = "BINANCE" | "BITGET";
export type ExchangeEnvironment = "TESTNET" | "PRODUCTION";

export interface LiveExchangeEnv {
  LIVE_TRADING_UID?: string;
  LIVE_EXCHANGE_ENVIRONMENT?: string;
  BINANCE_FUTURES_API_KEY?: string;
  BINANCE_FUTURES_API_SECRET?: string;
  BITGET_FUTURES_API_KEY?: string;
  BITGET_FUTURES_API_SECRET?: string;
  BITGET_FUTURES_PASSPHRASE?: string;
}

export class LiveExchangeError extends Error {
  constructor(public code: string, message: string, public status = 422) {
    super(message);
  }
}

const encoder = new TextEncoder();

async function hmacSha256(secret: string, message: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, encoder.encode(message));
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function exchangeCredentialsConfigured(env: LiveExchangeEnv, venue: ExchangeVenue): boolean {
  if (venue === "BINANCE") return Boolean(env.BINANCE_FUTURES_API_KEY && env.BINANCE_FUTURES_API_SECRET);
  return Boolean(env.BITGET_FUTURES_API_KEY && env.BITGET_FUTURES_API_SECRET && env.BITGET_FUTURES_PASSPHRASE);
}

export function isLiveOwner(env: LiveExchangeEnv, uid: string): boolean {
  return Boolean(env.LIVE_TRADING_UID && env.LIVE_TRADING_UID === uid);
}

export function exchangeEnvironment(env: LiveExchangeEnv): ExchangeEnvironment {
  return env.LIVE_EXCHANGE_ENVIRONMENT === "PRODUCTION" ? "PRODUCTION" : "TESTNET";
}

async function binanceAccount(env: LiveExchangeEnv, environment: ExchangeEnvironment): Promise<Record<string, unknown>> {
  const apiKey = env.BINANCE_FUTURES_API_KEY!;
  const secret = env.BINANCE_FUTURES_API_SECRET!;
  const params = new URLSearchParams({ recvWindow: "5000", timestamp: String(Date.now()) });
  const signature = toHex(await hmacSha256(secret, params.toString()));
  const base = environment === "TESTNET" ? "https://testnet.binancefuture.com" : "https://fapi.binance.com";
  const response = await fetch(base + "/fapi/v2/account?" + params.toString() + "&signature=" + signature, {
    headers: { "X-MBX-APIKEY": apiKey },
    signal: AbortSignal.timeout(8_000),
  });
  const data = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new LiveExchangeError("EXCHANGE_AUTH_FAILED", "Binance rejected the API credentials or account request.", 502);
  if (data.canTrade !== true) throw new LiveExchangeError("EXCHANGE_TRADING_NOT_ALLOWED", "The Binance futures account does not currently permit trading.", 403);
  const assets = Array.isArray(data.assets) ? data.assets as Array<Record<string, unknown>> : [];
  const usdt = assets.find((asset) => asset.asset === "USDT");
  return {
    venue: "BINANCE",
    environment,
    canTrade: true,
    quoteAsset: "USDT",
    availableBalance: typeof usdt?.availableBalance === "string" ? usdt.availableBalance : "0",
    walletBalance: typeof usdt?.walletBalance === "string" ? usdt.walletBalance : "0",
  };
}

async function bitgetAccount(env: LiveExchangeEnv, environment: ExchangeEnvironment): Promise<Record<string, unknown>> {
  const apiKey = env.BITGET_FUTURES_API_KEY!;
  const secret = env.BITGET_FUTURES_API_SECRET!;
  const passphrase = env.BITGET_FUTURES_PASSPHRASE!;
  const path = "/api/v2/mix/account/accounts";
  const query = "productType=USDT-FUTURES";
  const timestamp = String(Date.now());
  const signature = toBase64(await hmacSha256(secret, timestamp + "GET" + path + "?" + query));
  const headers: Record<string, string> = {
    "ACCESS-KEY": apiKey,
    "ACCESS-SIGN": signature,
    "ACCESS-TIMESTAMP": timestamp,
    "ACCESS-PASSPHRASE": passphrase,
    "Content-Type": "application/json",
    locale: "en-US",
  };
  if (environment === "TESTNET") headers.paptrading = "1";
  const response = await fetch("https://api.bitget.com" + path + "?" + query, {
    headers,
    signal: AbortSignal.timeout(8_000),
  });
  const data = await response.json() as { code?: string; msg?: string; data?: Array<Record<string, unknown>> };
  if (!response.ok || data.code !== "00000") {
    throw new LiveExchangeError("EXCHANGE_AUTH_FAILED", "Bitget rejected the API credentials or account request.", 502);
  }
  const usdt = (data.data ?? []).find((account) => account.marginCoin === "USDT");
  if (!usdt) throw new LiveExchangeError("QUOTE_ASSET_UNAVAILABLE", "No USDT futures account was returned by Bitget.", 422);
  return {
    venue: "BITGET",
    environment,
    canTrade: true,
    quoteAsset: "USDT",
    availableBalance: String(usdt.available ?? usdt.availableBalance ?? "0"),
    walletBalance: String(usdt.accountEquity ?? usdt.equity ?? "0"),
  };
}

export async function verifyExchangeAccount(
  env: LiveExchangeEnv,
  venue: ExchangeVenue,
): Promise<Record<string, unknown>> {
  if (!exchangeCredentialsConfigured(env, venue)) {
    throw new LiveExchangeError("EXCHANGE_CREDENTIALS_NOT_CONFIGURED", venue + " futures API credentials are not configured as Worker secrets.", 503);
  }
  const environment = exchangeEnvironment(env);
  try {
    return venue === "BINANCE"
      ? await binanceAccount(env, environment)
      : await bitgetAccount(env, environment);
  } catch (error) {
    if (error instanceof LiveExchangeError) throw error;
    throw new LiveExchangeError("EXCHANGE_CONNECTION_FAILED", "Could not verify the exchange account. Check connectivity and API permissions.", 502);
  }
}
