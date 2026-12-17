import test from "node:test";
import assert from "node:assert/strict";
import { recomputeFromTrades, APPROVAL_STANDARD } from "../functions/_lib/approval-policy.js";
import { auditValidation } from "../functions/_lib/critic-auditor.js";
import { reviewOrderIntent, activeRejection, isOwner } from "../functions/_lib/order-critic.js";

const fam = (name, group) => ({ confirmed: true, signals: [{ name, correlationGroup: group, direction: "buy" }] });
const ballot = () => ({
  market_structure: fam("structure", "s"), liquidity_behaviour: fam("sweep", "l"), momentum_volume: fam("fvg", "m"),
  execution_conditions: { confirmed: true, signals: [{ name: "spread", correlationGroup: "e" }] },
  risk_market_regime: { confirmed: true, signals: [{ name: "risk", correlationGroup: "r" }] },
});
const trades = (oosR, n = 120) => [
  ...Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, period: "train", r: 0.3, t: 1000 + i, regime: i % 2 ? "trend" : "range" })),
  ...Array.from({ length: n }, (_, i) => ({ id: `o${i}`, period: "oos", r: typeof oosR === "function" ? oosR(i) : oosR, t: 5000 + i, regime: i % 2 ? "trend" : "range" })),
];
const metrics = { maxDrawdownPct: 8, executionSuccessRate: 0.99 };

test("canonical approval thresholds retain transparent OOS and risk checks without cost multipliers", () => {
  assert.equal(APPROVAL_STANDARD.minOosTrades, 30);
  assert.equal(APPROVAL_STANDARD.minOosProfitFactor, 1.1);
  assert.equal(APPROVAL_STANDARD.maxDrawdownPct, 20);
  assert.equal(APPROVAL_STANDARD.minRegimes, 2);
  assert.equal(APPROVAL_STANDARD.minScore, 80);
  assert.deepEqual(APPROVAL_STANDARD.minDirectionalFamilies, { NEW_YORK: 4, LONDON: 3, ASIA: 3 });
  assert.equal("costStress" in APPROVAL_STANDARD, false);
});

test("recompute splits training from normal-cost out-of-sample results", () => {
  const r = recomputeFromTrades(trades(0.5));
  assert.equal(r.oosTrades, 120);
  assert.ok(Math.abs(r.oosExpectancyR - 0.5) < 1e-9);
  assert.deepEqual(r.independenceFailures, []);
});

test("overlap, duplicate ids and missing training split remain integrity failures", () => {
  const overlap = trades(0.5).map((t) => (t.period !== "train" ? { ...t, t: 1010 } : t));
  assert.ok(recomputeFromTrades(overlap).independenceFailures.includes("out_of_sample_overlaps_training_period"));
  const dup = trades(0.5); dup[50].id = dup[0].id;
  assert.ok(recomputeFromTrades(dup).independenceFailures.includes("duplicate_or_missing_trade_id"));
  assert.ok(recomputeFromTrades(trades(0.5).filter((t) => t.period !== "train")).independenceFailures.includes("no_training_trades_to_prove_the_split"));
});

test("audit approves independently recomputed normal-cost OOS performance across regimes", () => {
  const ok = auditValidation({ metrics, trades: trades((i) => (i % 4 === 0 ? -0.4 : 0.6)) });
  assert.equal(ok.independent, true);
  assert.deepEqual(ok.hardFailures, []);
  assert.equal(ok.decision, "approve_paper");
});

test("audit refuses submitted metrics with no trade list", () => {
  const r = auditValidation({ metrics: { ...metrics, outOfSampleTrades: 500, outOfSampleProfitFactor: 3, outOfSampleExpectancyR: 1, regimeExpectanciesR: { a: 1, b: 1 } } });
  assert.equal(r.decision, "collecting_evidence");
  assert.equal(r.evidencePending, true);
  assert.ok(r.hardFailures.includes("independent_recompute_missing"));
});

test("audit catches inflated submitted metrics without imposing synthetic costs", () => {
  const inflated = auditValidation({ metrics: { ...metrics, outOfSampleExpectancyR: 2 }, trades: trades((i) => (i % 4 === 0 ? -0.4 : 0.6)) });
  assert.ok(inflated.hardFailures.includes("submitted_metrics_do_not_match_recomputed"));
  const ordinaryCostLoss = auditValidation({ metrics, trades: trades(-0.2) });
  assert.ok(ordinaryCostLoss.hardFailures.includes("non_positive_out_of_sample_expectancy"));
  assert.equal(ordinaryCostLoss.decision, "quarantine");
});

// In-memory D1 for the three tables the order Critic touches.
function fakeDb({ down = false } = {}) {
  const st = { rejections: [], reinstatements: [], reviews: [] };
  return {
    st,
    prepare(sql) {
      return {
        bind: (...a) => ({
          first: async () => {
            if (down) throw new Error("d1 down");
            if (sql.includes("FROM strategy_rejections r")) {
              const [uid, session, sid, ver] = a;
              return st.rejections.filter((r) => r.uid === uid && r.session === session && r.sid === sid && r.ver === ver
                && !st.reinstatements.some((s) => s.sid === sid && s.ver === ver && s.at >= r.at)).at(-1) ? { reason: "failed", created_at: 1 } : null;
            }
            return null;
          },
          all: async () => ({ results: [] }),
          run: async () => { if (down) throw new Error("d1 down"); if (sql.includes("INTO critic_order_reviews")) st.reviews.push(a); return {}; },
        }),
      };
    },
  };
}
const order = { symbol: "XAUTUSDT", side: "BUY" };
const body = (extra = {}) => ({ session: "LONDON", strategyId: "S1", strategyVersion: "v1", clientOrderId: "c1", evidenceFamilies: ballot(), ...extra });

test("live order with a valid ballot is approved and the ballot is stored with a stable hash", async () => {
  const db = fakeDb();
  const a = await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "live", body: body(), order });
  assert.equal(a.allowed, true, a.reasons.join());
  assert.equal(db.st.reviews.length, 1);
  const b = await reviewOrderIntent({ LEDGER_DB: fakeDb() }, { uid: "u", mode: "live", body: body(), order });
  assert.equal(a.ballotHash, b.ballotHash);
  assert.match(a.ballotHash, /^[a-f0-9]{64}$/);
});

test("live order without a ballot, or with too few families, is refused and still recorded", async () => {
  const db = fakeDb();
  const none = await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "live", body: body({ evidenceFamilies: undefined }), order });
  assert.equal(none.allowed, false);
  assert.equal(none.error, "evidence_family_vote_failed");
  const thin = await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "live", body: body({ evidenceFamilies: { market_structure: fam("structure", "s") } }), order });
  assert.equal(thin.allowed, false);
  assert.equal(db.st.reviews.length, 2);
  assert.equal(db.st.reviews[0][8], "refused");
});

test("a rejected version is refused in Live and Paper until the owner reinstates it", async () => {
  const db = fakeDb();
  db.st.rejections.push({ uid: "u", session: "LONDON", sid: "S1", ver: "v1", at: 10 });
  for (const mode of ["live", "paper"]) {
    const r = await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode, body: body(), order });
    assert.equal(r.allowed, false, mode);
    assert.equal(r.error, "strategy_permanently_rejected");
  }
  assert.ok(await activeRejection(db, { uid: "u", session: "LONDON", strategyId: "S1", version: "v1" }));
  db.st.reinstatements.push({ sid: "S1", ver: "v1", at: 20 });
  assert.equal((await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "live", body: body(), order })).allowed, true);
  // A newer rejection after the reinstatement stands again.
  db.st.rejections.push({ uid: "u", session: "LONDON", sid: "S1", ver: "v1", at: 30 });
  assert.equal((await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "live", body: body(), order })).allowed, false);
});

test("Paper records the vote without blocking on it, and Live fails closed when the store is down", async () => {
  const db = fakeDb();
  const paper = await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "paper", body: body({ evidenceFamilies: undefined }), order });
  assert.equal(paper.allowed, true);
  assert.equal(paper.enforced, false);
  assert.equal(db.st.reviews[0][8], "observed");
  const live = await reviewOrderIntent({ LEDGER_DB: fakeDb({ down: true }) }, { uid: "u", mode: "live", body: body(), order });
  assert.equal(live.allowed, false);
  assert.equal(live.status, 503);
  const none = await reviewOrderIntent({}, { uid: "u", mode: "live", body: body(), order });
  assert.equal(none.error, "critic_store_unavailable");
});

test("only an explicit owner uid may reinstate; the wildcard never counts", () => {
  assert.equal(isOwner({ LIVE_TRADING_UIDS: "*" }, "u"), false);
  assert.equal(isOwner({ LIVE_TRADING_UIDS: "a, u" }, "u"), true);
  assert.equal(isOwner({}, "u"), false);
});


test("30 independent out-of-sample trades can qualify for paper approval", () => {
  const candidate = auditValidation({
    metrics: { ...metrics, maxDrawdownPct: 12 },
    trades: trades((i) => (i % 4 === 0 ? -0.4 : 0.6), 30),
  });
  assert.equal(candidate.independent, true);
  assert.equal(candidate.decision, "approve_paper");
  assert.equal(candidate.recomputed.oosTrades, 30);
});

test("self_approve records the Critic review for audit but never refuses a Live order", async () => {
  const db = fakeDb();
  db.st.rejections.push({ uid: "u", session: "LONDON", sid: "S1", ver: "v1", at: 10 });
  const thin = body({ evidenceFamilies: { market_structure: fam("structure", "s") } });
  const r = await reviewOrderIntent({ LEDGER_DB: db }, { uid: "u", mode: "live", body: thin, order, governance: "self_approve" });
  assert.equal(r.allowed, true);
  assert.equal(r.enforced, false);
  assert.ok(r.reasons.length >= 1, "failed checks stay visible in the record");
  assert.equal(db.st.reviews.length, 1);
  // The default is unchanged: without the owner override Live still fails closed.
  const strict = await reviewOrderIntent({ LEDGER_DB: fakeDb() }, { uid: "u", mode: "live", body: thin, order });
  assert.equal(strict.allowed, false);
});

test("self_approve does not need the Critic store to place a Live order", async () => {
  const r = await reviewOrderIntent({}, { uid: "u", mode: "live", body: body(), order, governance: "self_approve" });
  assert.equal(r.allowed, true);
});
