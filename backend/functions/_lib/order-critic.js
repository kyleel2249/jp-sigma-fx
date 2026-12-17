// Order-level Critic: every automated order, from every bot, in every mode, is reviewed here before execution.
// The review checks the rejected-strategy registry and the mandatory evidence-family ballot, and stores both for audit.
import { evaluateEvidenceFamilies } from "./session-intelligence.js";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(text) { return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))); }

/** Explicit owner only: '*' opens trading to every user and is never enough to release a rejected strategy. */
export function isOwner(env, uid) {
  return String(env.LIVE_TRADING_UIDS || "").split(",").map((s) => s.trim()).filter(Boolean).filter((s) => s !== "*").includes(uid);
}

/** The newest rejection of this exact strategy version that no later reinstatement has released, or null. */
export async function activeRejection(db, { uid, session, strategyId, version }) {
  if (!db?.prepare || !strategyId) return null;
  return await db.prepare("SELECT r.reason AS reason, r.created_at AS created_at FROM strategy_rejections r WHERE r.uid=?1 AND r.session=?2 AND r.strategy_id=?3 AND r.strategy_version=?4 AND NOT EXISTS (SELECT 1 FROM strategy_reinstatements s WHERE s.uid=r.uid AND s.session=r.session AND s.strategy_id=r.strategy_id AND s.strategy_version=r.strategy_version AND s.created_at>=r.created_at) ORDER BY r.created_at DESC LIMIT 1")
    .bind(uid, session, strategyId, version || strategyId).first();
}

const SESSIONS = ["NEW_YORK", "LONDON", "ASIA"];

/**
 * @returns {{allowed:boolean, enforced:boolean, checks:{name:string,passed:boolean,detail:string}[], reasons:string[], ballotHash:string, ballot:object, status:number, error?:string}}
 * Live is enforced and fails closed. Paper (non-executing) mode records the vote and the review, and only a
 * rejected strategy version is refused.
 */
export async function reviewOrderIntent(env, { uid, mode, body, order, now = Date.now(), governance = "enforce" }) {
  const live = mode === "live";
  // self_approve: the review and ballot are still stored for audit, but a failed check no longer refuses the order.
  const observe = governance === "self_approve";
  const session = SESSIONS.includes(String(body.session || "").toUpperCase()) ? String(body.session).toUpperCase() : "UNKNOWN";
  const direction = String(order?.side || "").toLowerCase();
  const strategyId = String(body.strategyId || "") || null;
  const version = String(body.strategyVersion || "") || strategyId;
  const db = env.LEDGER_DB;
  const checks = [];
  let status = 403, error = null;

  let rejection = null, storeOk = Boolean(db?.prepare);
  if (storeOk && SESSIONS.includes(session)) {
    try { rejection = await activeRejection(db, { uid, session, strategyId, version }); } catch { storeOk = false; }
  }
  checks.push({ name: "Rejected-strategy registry", passed: !rejection && (storeOk || !live),
    detail: rejection ? `rejected: ${rejection.reason}` : storeOk ? "not rejected" : "registry unavailable" });
  if (!storeOk && live && !observe) { status = 503; error = "critic_store_unavailable"; }
  if (rejection && !observe) error = "strategy_permanently_rejected";

  const ballot = evaluateEvidenceFamilies(body.evidenceFamilies && typeof body.evidenceFamilies === "object" ? body.evidenceFamilies : {}, direction, session === "UNKNOWN" ? "ASIA" : session);
  const hasBallot = Boolean(body.evidenceFamilies && typeof body.evidenceFamilies === "object" && Object.keys(body.evidenceFamilies).length);
  checks.push({ name: "Evidence-family ballot", passed: hasBallot && ballot.allowed,
    detail: !hasBallot ? "no evidence-family ballot attached" : ballot.allowed ? `${ballot.familyCount} directional families: ${ballot.confirmedFamilies.join(", ")}` : ballot.reasons.join("; ") });
  if (live && !observe && !error && !(hasBallot && ballot.allowed)) error = "evidence_family_vote_failed";

  const reasons = checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.detail}`);
  // Paper is observational except for rejected versions; Live needs every check.
  const allowed = observe ? true : live ? reasons.length === 0 : !rejection;
  if (!allowed && !error) error = "critic_refused";
  const ballotJson = JSON.stringify(ballot.normalized);
  const ballotHash = await sha256Hex(`${direction}|${session}|${ballotJson}`);
  let persisted = false;
  if (storeOk) {
    try {
      await db.prepare("INSERT INTO critic_order_reviews (uid,client_order_id,mode,session,strategy_id,strategy_version,symbol,direction,decision,enforced,ballot_hash,ballot,checks,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)")
        .bind(uid, body.clientOrderId ? String(body.clientOrderId) : null, mode, session, strategyId, version, order?.symbol || null, direction,
          allowed ? (reasons.length ? "observed" : "approved") : "refused", live ? 1 : 0, ballotHash,
          JSON.stringify({ ...ballot, normalized: ballot.normalized }), JSON.stringify(checks), now).run();
      persisted = true;
    } catch { persisted = false; }
  }
  // An unaudited Live order is not allowed: the record is part of the approval.
  if (live && !observe && allowed && !persisted) return { allowed: false, enforced: true, checks, reasons: [...reasons, "Audit record: could not be stored"], ballotHash, ballot, status: 503, error: "critic_audit_unavailable" };
  return { allowed, enforced: live && !observe, checks, reasons, ballotHash, ballot, status: allowed ? 200 : status, error: allowed ? undefined : error, persisted };
}
