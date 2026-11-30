import type { ExchangeEnvironment, ExchangeVenue } from "./live-exchange.js";

export type TestnetIntentState =
  | "CREATED" | "SUBMITTING" | "SUBMITTED" | "PROTECTED"
  | "FAILED" | "UNKNOWN";

export interface ExecutionGateInput {
  ownerAllowed: boolean;
  environment: ExchangeEnvironment;
  venue: ExchangeVenue;
  credentialsConfigured: boolean;
  exchangeConnected: boolean;
  authorization: {
    authorized: boolean;
    environment: string;
    expiresAt: string | null;
    revokedAt: string | null;
  } | null;
  tradingEnabled: boolean;
  emergencyStop: boolean;
  accountMode: string;
  nowMs: number;
}

export type ExecutionGateResult =
  | { allowed: true; expiresAt: string }
  | { allowed: false; code: string; reason: string };

export const TESTNET_BASE_URLS = Object.freeze({
  BITGET: "https://api.bitget.com",
});

export const EXECUTION_SYMBOLS = Object.freeze(["XAUTUSDT", "BTCUSDT", "SOPHUSDT"] as const);

export function validateTestnetExecutionGate(input: ExecutionGateInput): ExecutionGateResult {
  if (!input.ownerAllowed) return { allowed: false, code: "LIVE_OWNER_NOT_AUTHORIZED", reason: "The account is not on the exchange owner allowlist." };
  if (input.environment !== "TESTNET") return { allowed: false, code: "PRODUCTION_LOCKED", reason: "Order execution is restricted to testnet." };
  if (!input.credentialsConfigured) return { allowed: false, code: "EXCHANGE_CREDENTIALS_NOT_CONFIGURED", reason: "Testnet API credentials are not configured." };
  if (!input.exchangeConnected) return { allowed: false, code: "EXCHANGE_NOT_VERIFIED", reason: "Verify the testnet account before execution." };
  if (!input.authorization || !input.authorization.authorized ||
      input.authorization.environment !== "TESTNET" || input.authorization.revokedAt !== null) {
    return { allowed: false, code: "TESTNET_AUTHORIZATION_REQUIRED", reason: "A current testnet execution authorization is required." };
  }
  const expiresAtMs = input.authorization.expiresAt ? Date.parse(input.authorization.expiresAt) : NaN;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= input.nowMs) {
    return { allowed: false, code: "TESTNET_AUTHORIZATION_EXPIRED", reason: "The testnet execution authorization has expired." };
  }
  if (input.accountMode !== "DEMO") {
    return { allowed: false, code: "ACCOUNT_MODE_LOCKED", reason: "The app account must remain in DEMO mode during testnet validation." };
  }
  if (input.emergencyStop) return { allowed: false, code: "EMERGENCY_STOP", reason: "The emergency stop is active." };
  if (!input.tradingEnabled) return { allowed: false, code: "TRADING_DISABLED", reason: "Global trading is deactivated." };
  return { allowed: true, expiresAt: new Date(expiresAtMs).toISOString() };
}

export function isExecutionSymbol(value: string): value is typeof EXECUTION_SYMBOLS[number] {
  return (EXECUTION_SYMBOLS as readonly string[]).includes(value);
}

export function testnetBaseUrl(venue: ExchangeVenue, environment: ExchangeEnvironment): string {
  if (environment !== "TESTNET") throw new Error("PRODUCTION_LOCKED");
  if (venue !== "BITGET") throw new Error("UNSUPPORTED_EXCHANGE");
  return TESTNET_BASE_URLS.BITGET;
}

const encoder = new TextEncoder();

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Base64(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  let binary = "";
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function makeClientOrderId(uid: string, venue: ExchangeVenue, clientOrderId: string): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 10);
  const safeClient = clientOrderId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 18);
  if (!safeUid || safeClient.length < 8) throw new Error("INVALID_CLIENT_ORDER_ID");
  return ("JPS" + safeUid + venue[0] + safeClient).slice(0, 36);
}
