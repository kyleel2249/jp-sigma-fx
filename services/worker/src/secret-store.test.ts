import test from "node:test";
import assert from "node:assert/strict";
import { SECRET_DEFS, decryptValue, describeKeys, encryptValue, encryptionConfigured, findDef, hintFor, loadOverrides, validateValue, withStoredSecrets } from "./secret-store.js";

const KEY = "k".repeat(40);
type Row = { name: string; kind: "secret" | "setting"; value: string | null; ciphertext: string | null; iv: string | null; hint: string | null; updated_at: string };
const fakeDb = (rows: Row[] | Error) => ({ prepare: () => ({ all: async () => { if (rows instanceof Error) throw rows; return { results: rows }; } }) }) as never;

test("encrypts and decrypts, and binds ciphertext to its name", async () => {
  const { ciphertext, iv } = await encryptValue(KEY, "FRED_API_KEY", "super-secret-value-123");
  assert.ok(!ciphertext.includes("super-secret"));
  assert.equal(await decryptValue(KEY, "FRED_API_KEY", ciphertext, iv), "super-secret-value-123");
  await assert.rejects(decryptValue(KEY, "FMP_API_KEY", ciphertext, iv), "swapped name must fail");
  await assert.rejects(decryptValue("x".repeat(40), "FRED_API_KEY", ciphertext, iv), "wrong key must fail");
});
test("same plaintext produces different ciphertext (random IV)", async () => {
  const a = await encryptValue(KEY, "FRED_API_KEY", "same-value-123456"), b = await encryptValue(KEY, "FRED_API_KEY", "same-value-123456");
  assert.notEqual(a.ciphertext, b.ciphertext);
});
test("encryption requires a long key", () => {
  assert.equal(encryptionConfigured({}), false);
  assert.equal(encryptionConfigured({ SECRETS_ENCRYPTION_KEY: "short" }), false);
  assert.equal(encryptionConfigured({ SECRETS_ENCRYPTION_KEY: KEY }), true);
});
test("allow-list excludes safety-critical configuration", () => {
  for (const n of ["LIVE_TRADING_UID", "LIVE_EXCHANGE_ENVIRONMENT", "FIREBASE_PROJECT_ID", "SECRETS_ENCRYPTION_KEY", "DB"]) assert.equal(findDef(n), undefined, n);
  assert.equal(new Set(SECRET_DEFS.map((d) => d.name)).size, SECRET_DEFS.length);
});
test("validation", () => {
  const k = findDef("FRED_API_KEY")!;
  assert.deepEqual(validateValue(k, "  abcdefgh1234  "), { ok: true, value: "abcdefgh1234" });
  assert.equal(validateValue(k, "short").ok, false);
  assert.equal(validateValue(k, "has\nnewline-1234").ok, false);
  assert.equal(validateValue(k, 42).ok, false);
  assert.equal(validateValue(findDef("LLM_ENABLED")!, "true").ok, true);
  assert.equal(validateValue(findDef("LLM_ENABLED")!, "yes").ok, false);
  assert.equal(validateValue(findDef("LLM_DAILY_REQUEST_LIMIT")!, "51").ok, false);
  assert.equal(validateValue(findDef("LLM_DAILY_REQUEST_LIMIT")!, "10").ok, true);
  assert.equal(validateValue(findDef("OPENAI_MODEL")!, "gpt-x; drop").ok, false);
});
test("hint only reveals the tail of long keys", () => {
  assert.equal(hintFor("abcdefghijklmnop1234"), "…1234");
  assert.equal(hintFor("shortkey"), "set");
});
test("stored values override Cloudflare env; undecryptable rows are skipped", async () => {
  const enc = await encryptValue(KEY, "FRED_API_KEY", "from-the-app-123456");
  const rows: Row[] = [
    { name: "FRED_API_KEY", kind: "secret", value: null, ciphertext: enc.ciphertext, iv: enc.iv, hint: "…3456", updated_at: "" },
    { name: "FMP_API_KEY", kind: "secret", value: null, ciphertext: "AAAA", iv: "AAAA", hint: null, updated_at: "" },
    { name: "LLM_ENABLED", kind: "setting", value: "true", ciphertext: null, iv: null, hint: null, updated_at: "" },
    { name: "NOT_ALLOWED", kind: "setting", value: "x", ciphertext: null, iv: null, hint: null, updated_at: "" },
  ];
  const env = { DB: fakeDb(rows), SECRETS_ENCRYPTION_KEY: KEY, FRED_API_KEY: "from-cloudflare", LLM_ENABLED: "false" } as never as { DB: never; SECRETS_ENCRYPTION_KEY: string; FRED_API_KEY: string; LLM_ENABLED: string; FMP_API_KEY?: string };
  const merged = await withStoredSecrets(env as never) as typeof env;
  assert.equal(merged.FRED_API_KEY, "from-the-app-123456");
  assert.equal(merged.LLM_ENABLED, "true");
  assert.equal(merged.FMP_API_KEY, undefined);
  assert.deepEqual(Object.keys(await loadOverrides(fakeDb(rows), { SECRETS_ENCRYPTION_KEY: KEY })).sort(), ["FRED_API_KEY", "LLM_ENABLED"]);
});
test("falls back to plain env when the table is missing", async () => {
  const env = { DB: fakeDb(new Error("no such table")), FRED_API_KEY: "cf" };
  assert.equal(await withStoredSecrets(env as never), env);
});
test("settings are stored without encryption key; secrets need it", async () => {
  const rows: Row[] = [{ name: "LLM_ENABLED", kind: "setting", value: "true", ciphertext: null, iv: null, hint: null, updated_at: "" }];
  assert.equal((await loadOverrides(fakeDb(rows), {})).LLM_ENABLED, "true");
});
test("describeKeys never contains secret values and reports the source", () => {
  const rows: Row[] = [{ name: "FRED_API_KEY", kind: "secret", value: null, ciphertext: "ct", iv: "iv", hint: "…3456", updated_at: "" }];
  const list = describeKeys({ FMP_API_KEY: "cloud-secret-value", LLM_ENABLED: "false" }, rows);
  const by = (n: string) => list.find((k) => k.name === n)!;
  assert.deepEqual([by("FRED_API_KEY").source, by("FRED_API_KEY").hint], ["app", "…3456"]);
  assert.equal(by("FMP_API_KEY").source, "cloudflare");
  assert.equal(by("QUIVER_API_KEY").configured, false);
  assert.equal(by("LLM_ENABLED").value, "false");
  assert.ok(!JSON.stringify(list).includes("cloud-secret-value"));
});
