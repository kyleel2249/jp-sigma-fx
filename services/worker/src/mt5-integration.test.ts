// End to end: Worker routes -> signed HTTP -> real Python bridge (fake terminal), with real SQL migrations.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handleMt5 } from "./mt5-routes.js";
import { scheduledMt5 } from "./mt5-trading.js";

const SECRET = "integration-secret-".padEnd(48, "x");
const python = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
let sqlite: typeof import("node:sqlite") | null = null;
try { sqlite = await import("node:sqlite"); } catch { /* older Node */ }
const skip = !python || !sqlite ? "needs Python and node:sqlite" : false;

function d1() {
  const db = new sqlite!.DatabaseSync(":memory:");
  const dir = fileURLToPath(new URL("../migrations/", import.meta.url));
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(dir + file, "utf8"));
  db.exec("INSERT INTO app_users(uid) VALUES('owner'); INSERT INTO account_state(uid) VALUES('owner'); INSERT INTO global_controls(uid,enabled) VALUES('owner',1); INSERT INTO risk_limits(uid) VALUES('owner');");
  const statement = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args as never[]) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args as never[]) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args as never[]).changes) } }),
  });
  return { raw: db, DB: { prepare: (sql: string) => statement(sql) } as unknown as D1Database };
}

async function bridge(mode: string): Promise<{ url: string; child: ChildProcess }> {
  const script = fileURLToPath(new URL("../../mt5-bridge/tests/serve_fake.py", import.meta.url));
  const child = spawn(python!, ["-u", script, SECRET, mode], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<string>((resolve, reject) => {
    child.stdout!.once("data", (d) => resolve(String(d).trim()));
    child.once("exit", () => reject(new Error("bridge exited")));
  });
  return { url: "http://127.0.0.1:" + port, child };
}

async function setup(mode: string) {
  const b = await bridge(mode), db = d1();
  const env = { DB: db.DB, MT5_BRIDGE_URL: b.url, MT5_BRIDGE_SECRET: SECRET, LIVE_TRADING_UID: "owner" };
  const call = async (path: string, method = "GET", body?: unknown, uid = "owner") => {
    const res = await handleMt5(new Request("https://w.test" + path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, uid);
    return { status: res.status, data: await res.json() as any };
  };
  return { ...db, env, call, stop: () => b.child.kill() };
}
const ORDER = { clientOrderId: "manual-00000001", symbol: "EURUSD", side: "BUY", stopPrice: "1.098", takeProfitPrice: "1.104" };

test("status, candles, order, levels and close", { skip }, async () => {
  const t = await setup("demo");
  try {
    const status = await t.call("/v1/mt5/status");
    assert.equal(status.data.connected, true, JSON.stringify(status.data));
    assert.equal(status.data.ordersAllowed, true);
    assert.equal((await t.call("/v1/mt5/symbols?search=eur")).data.symbols[0].symbol, "EURUSD");
    const candles = await t.call("/v1/mt5/candles?symbol=EURUSD&interval=1m&limit=5");
    assert.equal(candles.data.candles.length, 5);
    assert.ok(Math.abs(candles.data.candles[4].time - Date.now()) < 180_000, "times are UTC");

    const preview = await t.call("/v1/mt5/orders/preview", "POST", ORDER);
    assert.equal(preview.data.plan.approved, true, JSON.stringify(preview.data));
    const placed = await t.call("/v1/mt5/orders", "POST", ORDER);
    assert.equal(placed.data.order.state, "FILLED", JSON.stringify(placed.data));
    const again = await t.call("/v1/mt5/orders", "POST", ORDER);
    assert.equal(again.data.idempotent, true);
    assert.equal((await t.call("/v1/mt5/orders", "POST", { ...ORDER, side: "SELL" })).data.error, "CLIENT_ORDER_ID_REUSED");

    const positions = (await t.call("/v1/mt5/positions")).data.positions;
    assert.equal(positions.length, 1);
    const ticket = positions[0].ticket;
    assert.equal((await t.call(`/v1/mt5/positions/${ticket}/levels`, "PATCH", { stopPrice: "1.097" })).data.error, "STOP_WIDENING_BLOCKED");
    assert.equal((await t.call(`/v1/mt5/positions/${ticket}/levels`, "PATCH", { stopPrice: "1.099" })).status, 200);
    t.raw.exec("UPDATE global_controls SET enabled=0,emergency_stop=1");
    assert.equal((await t.call("/v1/mt5/orders", "POST", { ...ORDER, clientOrderId: "manual-00000002" })).data.error, "EMERGENCY_STOP");
    assert.equal((await t.call(`/v1/mt5/positions/${ticket}/close`, "POST")).status, 200, "closing stays possible during emergency stop");
    assert.equal((await t.call("/v1/mt5/orders")).data.orders.length, 1);
  } finally { t.stop(); }
});

test("non-owner and wrong secret are refused", { skip }, async () => {
  const t = await setup("demo");
  try {
    assert.equal((await t.call("/v1/mt5/positions", "GET", undefined, "intruder")).status, 403);
    assert.equal((await t.call("/v1/mt5/status", "GET", undefined, "intruder")).data.ownerAllowed, false);
    t.env.MT5_BRIDGE_SECRET = "wrong".padEnd(40, "z");
    assert.equal((await t.call("/v1/mt5/status")).data.error, "MT5_BRIDGE_AUTH_FAILED");
  } finally { t.stop(); }
});

test("real accounts are read-only", { skip }, async () => {
  const t = await setup("real");
  try {
    assert.equal((await t.call("/v1/mt5/status")).data.ordersAllowed, false);
    assert.equal((await t.call("/v1/mt5/candles?symbol=EURUSD&interval=5m")).status, 200);
    const r = await t.call("/v1/mt5/orders", "POST", ORDER);
    assert.deepEqual([r.status, r.data.error], [423, "REAL_ACCOUNT_LOCKED"]);
  } finally { t.stop(); }
});

test("uncertain outcome blocks further orders until the owner resolves it", { skip }, async () => {
  const t = await setup("silent");
  try {
    assert.equal((await t.call("/v1/mt5/orders", "POST", ORDER)).data.order.state, "UNKNOWN");
    const next = await t.call("/v1/mt5/orders", "POST", { ...ORDER, clientOrderId: "manual-00000002" });
    assert.equal(next.data.error, "UNRESOLVED_MT5_ORDER");
    const path = `/v1/mt5/orders/${ORDER.clientOrderId}/reconcile`;
    assert.equal((await t.call(path, "POST", {})).data.order.state, "UNKNOWN");
    assert.equal((await t.call(path, "POST", { confirmation: "CONFIRMED NOT EXECUTED" })).data.order.state, "REJECTED");
  } finally { t.stop(); }
});

test("unreachable bridge fails safely", { skip }, async () => {
  const t = await setup("demo");
  t.stop();
  await new Promise((r) => setTimeout(r, 200));
  const r = await t.call("/v1/mt5/orders", "POST", ORDER);
  assert.equal(r.data.error, "MT5_BRIDGE_UNREACHABLE");
  assert.equal((await t.call("/v1/mt5/orders")).data.orders.length, 0);
});

test("agent cycle respects switches and auto-trade", { skip }, async () => {
  const t = await setup("demo");
  try {
    assert.equal(await scheduledMt5(t.env, "owner"), null, "off by default");
    assert.equal((await t.call("/v1/mt5/autotrade", "PUT", { enabled: true, symbols: [], interval: "5m" })).status, 400);
    assert.equal((await t.call("/v1/mt5/autotrade", "PUT", { enabled: true, symbols: ["EURUSD"], interval: "1m" })).status, 200);
    assert.equal((await scheduledMt5(t.env, "owner"))?.status, "idle", "no agents enabled yet");
    t.raw.exec("INSERT INTO strategy_controls(uid,strategy_id,enabled) VALUES('owner','momentum',1)");
    const cycle = await scheduledMt5(t.env, "owner");
    assert.equal(cycle?.status, "evaluated", JSON.stringify(cycle));
    t.raw.exec("UPDATE global_controls SET enabled=0");
    assert.equal((await t.call("/v1/mt5/agents/cycle", "POST")).data.status, "paused");
  } finally { t.stop(); }
});
