export type ExchangeVenue = "BINANCE" | "BITGET";
export type ExchangeEnvironment = "TESTNET" | "PRODUCTION";

export interface LiveExchangeEnv {
  LIVE_TRADING_UID?: string;
  LIVE_EXCHANGE_ENVIRONMENT?: string;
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

function toBase64(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function exchangeCredentialsConfigured(env: LiveExchangeEnv, venue: ExchangeVenue): boolean {
  return venue === "BITGET" && Boolean(env.BITGET_FUTURES_API_KEY && env.BITGET_FUTURES_API_SECRET && env.BITGET_FUTURES_PASSPHRASE);
}

export function isLiveOwner(env: LiveExchangeEnv, uid: string): boolean {
  return Boolean(env.LIVE_TRADING_UID && env.LIVE_TRADING_UID === uid);
}

export function exchangeEnvironment(env: LiveExchangeEnv): ExchangeEnvironment {
  return env.LIVE_EXCHANGE_ENVIRONMENT === "PRODUCTION" ? "PRODUCTION" : "TESTNET";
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
    "ACCESS-KEY": apiKey, "ACCESS-SIGN": signature, "ACCESS-TIMESTAMP": timestamp,
    "ACCESS-PASSPHRASE": passphrase, "Content-Type": "application/json", locale: "en-US",
  };
  if (environment === "TESTNET") headers.paptrading = "1";
  const response = await fetch("https://api.bitget.com" + path + "?" + query, {
    headers, signal: AbortSignal.timeout(8_000),
  });
  const data = await response.json() as { code?: string; msg?: string; data?: Array<Record<string, unknown>> };
  if (!response.ok || data.code !== "00000") throw new LiveExchangeError("EXCHANGE_AUTH_FAILED", "Bitget rejected the API credentials or account request.", 502);
  const usdt = (data.data ?? []).find((account) => account.marginCoin === "USDT");
  if (!usdt) throw new LiveExchangeError("QUOTE_ASSET_UNAVAILABLE", "No USDT futures account was returned by Bitget.", 422);
  return {
    venue: "BITGET", environment, canTrade: true, quoteAsset: "USDT",
    availableBalance: String(usdt.available ?? usdt.availableBalance ?? "0"),
    walletBalance: String(usdt.accountEquity ?? usdt.equity ?? "0"),
  };
}

export async function verifyExchangeAccount(env: LiveExchangeEnv, venue: ExchangeVenue): Promise<Record<string, unknown>> {
  if (!exchangeCredentialsConfigured(env, venue)) {
    throw new LiveExchangeError("EXCHANGE_CREDENTIALS_NOT_CONFIGURED", "Bitget futures API credentials are not configured as Worker secrets.", 503);
  }
  try { return await bitgetAccount(env, exchangeEnvironment(env)); }
  catch (error) {
    if (error instanceof LiveExchangeError) throw error;
    throw new LiveExchangeError("EXCHANGE_CONNECTION_FAILED", "Could not verify the Bitget account. Check connectivity and API permissions.", 502);
  }
}
