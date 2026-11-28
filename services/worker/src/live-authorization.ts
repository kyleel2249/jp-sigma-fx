export interface TestnetAuthorizationInput {
  ownerAllowed: boolean;
  environment: string;
  exchangeConnected: boolean;
  confirmation: unknown;
  authTimeSeconds: number;
  nowSeconds: number;
}

export type TestnetAuthorizationResult =
  | { allowed: true; expiresAt: number }
  | { allowed: false; code: string; reason: string };

export const TESTNET_CONFIRMATION = "ENABLE TESTNET EXECUTION";
export const TESTNET_AUTHORIZATION_TTL_SECONDS = 30 * 60;
export const RECENT_AUTH_MAX_AGE_SECONDS = 5 * 60;

export function validateTestnetAuthorization(input: TestnetAuthorizationInput): TestnetAuthorizationResult {
  if (!input.ownerAllowed) return { allowed: false, code: "LIVE_OWNER_NOT_AUTHORIZED", reason: "This account is not on the exchange owner allowlist." };
  if (input.environment !== "TESTNET") return { allowed: false, code: "PRODUCTION_LOCKED", reason: "This authorization gate is restricted to testnet." };
  if (!input.exchangeConnected) return { allowed: false, code: "EXCHANGE_NOT_VERIFIED", reason: "Verify the exchange testnet account before authorizing execution." };
  if (input.confirmation !== TESTNET_CONFIRMATION) return { allowed: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", reason: "The exact confirmation phrase is required." };
  if (!Number.isSafeInteger(input.authTimeSeconds) || input.authTimeSeconds <= 0 ||
      input.authTimeSeconds > input.nowSeconds + 60 ||
      input.nowSeconds - input.authTimeSeconds > RECENT_AUTH_MAX_AGE_SECONDS) {
    return { allowed: false, code: "RECENT_AUTHENTICATION_REQUIRED", reason: "Sign in again before authorizing testnet execution." };
  }
  return { allowed: true, expiresAt: input.nowSeconds + TESTNET_AUTHORIZATION_TTL_SECONDS };
}
