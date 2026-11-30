import { bridgeOrigin, MIN_BRIDGE_SECRET } from "./mt5-client.js";
// Owner-managed API keys entered from the app. Secrets are encrypted at rest; values are never returned to clients.
export type DefKind = "secret" | "setting";
export interface SecretDef { name: string; label: string; group: string; kind: DefKind; options?: string[] }

const secret = (name: string, label: string, group: string): SecretDef => ({ name, label, group, kind: "secret" });
const setting = (name: string, label: string, group: string, options?: string[]): SecretDef => ({ name, label, group, kind: "setting", ...(options ? { options } : {}) });

/** Allow-list. Safety-critical config (LIVE_TRADING_UID, LIVE_EXCHANGE_ENVIRONMENT, FIREBASE_PROJECT_ID, the encryption key) is deliberately NOT editable from the app. */
export const SECRET_DEFS: SecretDef[] = [
  secret("COINGECKO_API_KEY", "CoinGecko", "Crypto data"),
  secret("COINMARKETCAP_API_KEY", "CoinMarketCap", "Crypto data"),
  secret("COINMARKETCAL_API_KEY", "CoinMarketCal", "Crypto data"),
  secret("TOKENOMIST_API_KEY", "Tokenomist", "Crypto data"),
  secret("INFURA_API_KEY", "Infura", "Crypto data"),
  secret("FRED_API_KEY", "FRED (macro)", "Macro & equities"),
  secret("ALPHAVANTAGE_API_KEY", "Alpha Vantage", "Macro & equities"),
  secret("FINNHUB_API_KEY", "Finnhub", "Macro & equities"),
  secret("FMP_API_KEY", "Financial Modeling Prep", "Macro & equities"),
  secret("QUIVER_API_KEY", "Quiver Quantitative", "Macro & equities"),
  secret("ALPACA_API_KEY_ID", "Alpaca key ID", "Macro & equities"),
  secret("ALPACA_API_SECRET_KEY", "Alpaca secret", "Macro & equities"),
  secret("OPENAI_API_KEY", "OpenAI", "AI providers"),
  secret("GEMINI_API_KEY", "Google Gemini", "AI providers"),
  secret("ANTHROPIC_API_KEY", "Anthropic Claude", "AI providers"),
  secret("GROK_API_KEY", "xAI Grok", "AI providers"),
  secret("BINANCE_FUTURES_API_KEY", "Binance futures key", "Exchanges (testnet)"),
  secret("BINANCE_FUTURES_API_SECRET", "Binance futures secret", "Exchanges (testnet)"),
  secret("BITGET_FUTURES_API_KEY", "Bitget futures key", "Exchanges (testnet)"),
  secret("BITGET_FUTURES_API_SECRET", "Bitget futures secret", "Exchanges (testnet)"),
  secret("BITGET_FUTURES_PASSPHRASE", "Bitget passphrase", "Exchanges (testnet)"),
  setting("MT5_BRIDGE_URL", "MT5 bridge URL (https)", "MetaTrader 5"),
  secret("MT5_BRIDGE_SECRET", "MT5 bridge shared secret", "MetaTrader 5"),
  setting("LLM_ENABLED", "AI analysis enabled", "AI settings", ["true", "false"]),
  setting("LLM_PRIMARY_PROVIDER", "Primary AI provider", "AI settings", ["OPENAI", "GEMINI", "CLAUDE", "GROK"]),
  setting("LLM_DAILY_REQUEST_LIMIT", "Daily AI request limit (1-50)", "AI settings"),
  setting("OPENAI_MODEL", "OpenAI model", "AI settings"),
  setting("GEMINI_MODEL", "Gemini model", "AI settings"),
  setting("ANTHROPIC_MODEL", "Claude model", "AI settings"),
  setting("GROK_MODEL", "Grok model", "AI settings"),
];
const DEFS = new Map(SECRET_DEFS.map((d) => [d.name, d]));
export const findDef = (name: unknown): SecretDef | undefined => (typeof name === "string" ? DEFS.get(name) : undefined);

export interface SecretStoreEnv { SECRETS_ENCRYPTION_KEY?: string }
export const encryptionConfigured = (env: SecretStoreEnv): boolean => typeof env.SECRETS_ENCRYPTION_KEY === "string" && env.SECRETS_ENCRYPTION_KEY.length >= 32;

export function validateValue(def: SecretDef, raw: unknown): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== "string") return { ok: false, reason: "Value must be text." };
  const value = raw.trim();
  if (def.kind === "secret") {
    if (value.length < 8 || value.length > 512) return { ok: false, reason: "Key must be 8 to 512 characters." };
    if (!/^[\x20-\x7E]+$/.test(value)) return { ok: false, reason: "Key contains unsupported characters." };
    if (def.name === "MT5_BRIDGE_SECRET" && value.length < MIN_BRIDGE_SECRET) return { ok: false, reason: "Use at least " + MIN_BRIDGE_SECRET + " characters, matching the bridge's .env file." };
    return { ok: true, value };
  }
  if (def.name === "MT5_BRIDGE_URL") {
    const origin = bridgeOrigin(value);
    return origin ? { ok: true, value: origin } : { ok: false, reason: "Enter an https:// address with no path, for example https://mt5.example.com" };
  }
  if (def.options) return def.options.includes(value) ? { ok: true, value } : { ok: false, reason: "Choose one of: " + def.options.join(", ") };
  if (def.name === "LLM_DAILY_REQUEST_LIMIT") {
    const n = Number(value);
    return /^\d{1,2}$/.test(value) && n >= 1 && n <= 50 ? { ok: true, value } : { ok: false, reason: "Enter a whole number from 1 to 50." };
  }
  return /^[A-Za-z0-9._:\/-]{1,80}$/.test(value) ? { ok: true, value } : { ok: false, reason: "Use letters, numbers and . _ : / - only." };
}

const b64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function aesKey(secretKey: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secretKey));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
/** AAD binds each ciphertext to its secret name, so rows cannot be swapped between names. */
export async function encryptValue(secretKey: string, name: string, plain: string): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, await aesKey(secretKey), new TextEncoder().encode(plain));
  return { ciphertext: b64(new Uint8Array(ct)), iv: b64(iv) };
}
export async function decryptValue(secretKey: string, name: string, ciphertext: string, iv: string): Promise<string> {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv), additionalData: new TextEncoder().encode(name) }, await aesKey(secretKey), unb64(ciphertext));
  return new TextDecoder().decode(pt);
}
export const hintFor = (value: string): string => (value.length >= 16 ? "…" + value.slice(-4) : "set");

interface Row { name: string; kind: DefKind; value: string | null; ciphertext: string | null; iv: string | null; hint: string | null; updated_at: string }
type Db = Pick<D1Database, "prepare">;

export async function listRows(db: Db): Promise<Row[]> {
  const r = await db.prepare("SELECT name,kind,value,ciphertext,iv,hint,updated_at FROM app_secrets").all<Row>();
  return r.results ?? [];
}

/** Decrypts every stored row that is still allow-listed. Undecryptable rows (e.g. rotated encryption key) are skipped, never fatal. */
export async function loadOverrides(db: Db, env: SecretStoreEnv): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const row of await listRows(db)) {
    const def = findDef(row.name);
    if (!def || def.kind !== row.kind) continue;
    if (row.kind === "setting" && row.value !== null) { out[row.name] = row.value; continue; }
    if (row.kind === "secret" && row.ciphertext && row.iv && encryptionConfigured(env)) {
      try { out[row.name] = await decryptValue(env.SECRETS_ENCRYPTION_KEY!, row.name, row.ciphertext, row.iv); } catch { /* skip */ }
    }
  }
  return out;
}

/** Returns env with app-entered values layered over Cloudflare values. Any failure (e.g. migration not applied yet) falls back to plain env. */
export async function withStoredSecrets<E extends SecretStoreEnv & { DB: D1Database }>(env: E): Promise<E> {
  try {
    const overrides = await loadOverrides(env.DB, env);
    return Object.keys(overrides).length ? ({ ...env, ...overrides } as E) : env;
  } catch { return env; }
}

export async function saveValue(db: Db, env: SecretStoreEnv, def: SecretDef, value: string, uid: string): Promise<void> {
  if (def.kind === "setting") {
    await db.prepare("INSERT INTO app_secrets(name,kind,value,ciphertext,iv,hint,updated_by) VALUES(?,'setting',?,NULL,NULL,NULL,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value,ciphertext=NULL,iv=NULL,hint=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by=excluded.updated_by").bind(def.name, value, uid).run();
    return;
  }
  const { ciphertext, iv } = await encryptValue(env.SECRETS_ENCRYPTION_KEY!, def.name, value);
  await db.prepare("INSERT INTO app_secrets(name,kind,value,ciphertext,iv,hint,updated_by) VALUES(?,'secret',NULL,?,?,?,?) ON CONFLICT(name) DO UPDATE SET value=NULL,ciphertext=excluded.ciphertext,iv=excluded.iv,hint=excluded.hint,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_by=excluded.updated_by").bind(def.name, ciphertext, iv, hintFor(value), uid).run();
}
export async function removeValue(db: Db, name: string): Promise<void> {
  await db.prepare("DELETE FROM app_secrets WHERE name=?").bind(name).run();
}

export interface KeyStatus { name: string; label: string; group: string; kind: DefKind; configured: boolean; source: "app" | "cloudflare" | null; hint: string | null; value?: string; options?: string[] }
/** Status list for the owner UI. Secret values are never included; settings show their current (non-sensitive) value. */
export function describeKeys(raw: Record<string, unknown>, rows: Row[]): KeyStatus[] {
  const stored = new Map(rows.map((r) => [r.name, r]));
  return SECRET_DEFS.map((def) => {
    const row = stored.get(def.name);
    const cloud = raw[def.name];
    const cloudSet = typeof cloud === "string" && cloud.length > 0;
    const base = { name: def.name, label: def.label, group: def.group, kind: def.kind, ...(def.options ? { options: def.options } : {}) };
    if (row && row.kind === def.kind) return { ...base, configured: true, source: "app" as const, hint: def.kind === "secret" ? row.hint : null, ...(def.kind === "setting" ? { value: row.value ?? "" } : {}) };
    return { ...base, configured: cloudSet, source: cloudSet ? ("cloudflare" as const) : null, hint: null, ...(def.kind === "setting" && cloudSet ? { value: cloud as string } : {}) };
  });
}
