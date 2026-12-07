import { corsHeaders, error, json, rateLimit, clientKey } from "../_lib/http.js";
import { requireUser } from "../_lib/auth.js";
import { auditValidation, diagnoseTrade, makeTradeLifecycle } from "../_lib/critic-auditor.js";
import { activeRejection, isOwner } from "../_lib/order-critic.js";
const bodyOf=async r=>{try{return await r.json()}catch{return null}};
export async function onRequestPost({request,env}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit("critic:"+clientKey(request),15,60000)) return error(429,"rate_limited");
  const auth=await requireUser(request,env); if(auth.error) return error(401,auth.error);
  const body=await bodyOf(request); if(!body||typeof body!=="object") return error(400,"invalid_json");
  const session=String(body.session||"").toUpperCase();
  if(!["NEW_YORK","LONDON","ASIA"].includes(session)) return error(400,"invalid_session");
  if(body.action==="diagnose") {
    const diagnosis=diagnoseTrade(body.trade||{});
    if(!env.LEDGER_DB?.prepare) return error(503,"diagnostic_persistence_unavailable");
    const tradeId=String(body.trade?.tradeId||"");
    if(!tradeId) return error(400,"diagnostic_trade_id_required");
    try {
      await env.LEDGER_DB.prepare("INSERT INTO critic_diagnostics (uid,session,trade_id,strategy_id,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(uid,trade_id) DO UPDATE SET payload=excluded.payload,created_at=excluded.created_at").bind(auth.uid,session,tradeId,body.trade?.strategyId||null,JSON.stringify({trade:body.trade||{},diagnosis}),Date.now()).run();
      return json({ok:true,session,...diagnosis,persisted:true},200,cors);
    } catch(e) { return error(503,"diagnostic_persistence_unavailable"); }
  }
  if(body.action==="experiment") {
    const strategyId=String(body.strategyId||""), version=String(body.strategyVersion||"");
    const parentVersion=String(body.parentVersion||"");
    const fingerprint=String(body.holdoutFingerprint||"");
    const stage=String(body.stage||"");
    if(!strategyId||!version||!parentVersion||!/^[a-f0-9]{64}$/i.test(fingerprint)||
      !/^[a-f0-9]{64}$/i.test(version)||!["proposed","training","validation","reject","quarantine"].includes(stage)) return error(400,"invalid_experiment_metadata");
    if(!env.LEDGER_DB?.prepare) return error(503,"experiment_persistence_unavailable");
    const payload=body.payload&&typeof body.payload==="object"?body.payload:{};
    const reason=String(body.reason||"");
    try {
      const existing=await env.LEDGER_DB.prepare("SELECT stage FROM strategy_experiment_versions WHERE uid=?1 AND session=?2 AND strategy_id=?3 AND strategy_version=?4 AND holdout_fingerprint=?5 LIMIT 1")
        .bind(auth.uid,session,strategyId,version,fingerprint).first();
      const rejected=await activeRejection(env.LEDGER_DB,{uid:auth.uid,session,strategyId,version});
      if(rejected && !["reject","quarantine"].includes(stage)) return error(409,"strategy_permanently_rejected");
      if(!existing && ["proposed","training","validation"].includes(stage)) {
        // A rejected idea may not be recycled as a child version, nor retested on the holdout that already judged it.
        const lineage=await env.LEDGER_DB.prepare("SELECT r.strategy_version AS v, r.holdout_fingerprint AS f FROM strategy_rejections r WHERE r.uid=?1 AND r.session=?2 AND r.strategy_id=?3 AND NOT EXISTS (SELECT 1 FROM strategy_reinstatements s WHERE s.uid=r.uid AND s.session=r.session AND s.strategy_id=r.strategy_id AND s.strategy_version=r.strategy_version AND s.created_at>=r.created_at)")
          .bind(auth.uid,session,strategyId).all();
        const rows=lineage?.results||[];
        if(rows.some(r=>r.v===parentVersion)) return error(409,"rejected_lineage_requires_manual_reinstatement");
        if(rows.some(r=>String(r.f).toLowerCase()===fingerprint.toLowerCase())) return error(409,"holdout_reuse_after_rejection");
      }
      const active=await env.LEDGER_DB.prepare("SELECT COUNT(*) AS count FROM strategy_experiment_versions v WHERE v.uid=?1 AND v.session=?2 AND v.stage IN ('proposed','training','validation') AND v.created_at>?3 AND NOT EXISTS (SELECT 1 FROM strategy_experiments e WHERE e.uid=v.uid AND e.session=v.session AND e.strategy_id=v.strategy_id AND e.strategy_version=v.strategy_version AND e.holdout_fingerprint=v.holdout_fingerprint AND e.status='approve_paper') AND NOT EXISTS (SELECT 1 FROM strategy_rejections r WHERE r.uid=v.uid AND r.session=v.session AND r.strategy_id=v.strategy_id AND r.strategy_version=v.strategy_version AND r.holdout_fingerprint=v.holdout_fingerprint)")
        .bind(auth.uid,session,Date.now()-7*86400000).first();
      if(!existing && ["proposed","training","validation"].includes(stage) && Number(active?.count||0)>=3)
        return error(429,"experiment_budget_exhausted");
      await env.LEDGER_DB.prepare("INSERT OR IGNORE INTO strategy_experiment_versions (uid,session,strategy_id,strategy_version,parent_version,holdout_fingerprint,stage,reason,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)")
        .bind(auth.uid,session,strategyId,version,parentVersion,fingerprint,stage,reason||null,JSON.stringify(payload),Date.now()).run();
      if(stage==="reject"||stage==="quarantine") {
        await env.LEDGER_DB.prepare("INSERT OR IGNORE INTO strategy_rejections (uid,session,strategy_id,strategy_version,holdout_fingerprint,reason,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)")
          .bind(auth.uid,session,strategyId,version,fingerprint,reason||stage,JSON.stringify(payload),Date.now()).run();
      }
      return json({ok:true,persisted:true,session,strategyId,strategyVersion:version,stage,budgetRemaining:Math.max(0,3-Number(active?.count||0))},200,cors);
    } catch(e) { return error(503,"experiment_persistence_unavailable"); }
  }
  if(body.action==="score") {
    const result=auditValidation({metrics:body.metrics||{},trades:Array.isArray(body.trades)?body.trades.slice(0,5000):[]});
    if(!env.LEDGER_DB?.prepare) return error(503,"critic_persistence_unavailable");
    {
      const strategyId=String(body.strategyId||"unassigned"), version=String(body.strategyVersion||strategyId);
      const fingerprint=String(body.metrics?.holdoutFingerprint||"MISSING");
      try {
        await env.LEDGER_DB.prepare("INSERT INTO critic_audits (uid,session,strategy_id,score,decision,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)").bind(auth.uid,session,strategyId,result.score,result.decision,JSON.stringify({metrics:body.metrics||{},result}),Date.now()).run();
        await env.LEDGER_DB.prepare("INSERT INTO strategy_experiments (uid,session,strategy_id,strategy_version,holdout_fingerprint,status,score,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)").bind(auth.uid,session,strategyId,version,fingerprint||null,result.decision,result.score,JSON.stringify({metrics:body.metrics||{},result}),Date.now()).run();
        if(result.decision==="reject"||result.decision==="quarantine") {
          await env.LEDGER_DB.prepare("UPDATE strategy_experiment_versions SET stage=?1,reason=?2,payload=?3,created_at=?4 WHERE uid=?5 AND session=?6 AND strategy_id=?7 AND strategy_version=?8 AND holdout_fingerprint=?9 AND stage IN ('proposed','training','validation')")
            .bind(result.decision,result.hardFailures.join("; ")||"score_below_approval_threshold",JSON.stringify({metrics:body.metrics||{},result}),Date.now(),auth.uid,session,strategyId,version,fingerprint).run();
          await env.LEDGER_DB.prepare("INSERT OR IGNORE INTO strategy_rejections (uid,session,strategy_id,strategy_version,holdout_fingerprint,reason,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)").bind(auth.uid,session,strategyId,version,fingerprint||null,result.hardFailures.join("; ")||"score_below_approval_threshold",JSON.stringify({metrics:body.metrics||{},result}),Date.now()).run();
        }
      } catch(e) { return error(503,"critic_persistence_unavailable"); }
    }
    return json({ok:true,session,strategyId:body.strategyId||"unassigned",...result},200,cors);
  }
  if(body.action==="reinstate") {
    const strategyId=String(body.strategyId||""), version=String(body.strategyVersion||""), reason=String(body.reason||"").trim();
    if(!isOwner(env,auth.uid)) return error(403,"reinstatement_requires_owner");
    if(!strategyId||!version||reason.length<20) return error(400,"reinstatement_requires_version_and_reason_of_20_characters");
    if(!env.LEDGER_DB?.prepare) return error(503,"critic_persistence_unavailable");
    try {
      const rejected=await activeRejection(env.LEDGER_DB,{uid:auth.uid,session,strategyId,version});
      if(!rejected) return error(404,"no_active_rejection_for_version");
      await env.LEDGER_DB.prepare("INSERT INTO strategy_reinstatements (uid,session,strategy_id,strategy_version,reason,reinstated_by,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)").bind(auth.uid,session,strategyId,version,reason,auth.uid,Date.now()).run();
      return json({ok:true,reinstated:true,session,strategyId,strategyVersion:version,note:"The version may be evolved or traded again, but it needs a fresh approval."},200,cors);
    } catch(e) { return error(503,"critic_persistence_unavailable"); }
  }
  if(body.action==="lifecycle") {
    let lifecycle;
    try { lifecycle=makeTradeLifecycle(body.trade||{}); } catch(e) { return error(400,e.message); }
    if(!env.LEDGER_DB?.prepare) return error(503,"lifecycle_persistence_unavailable");
    try {
      await env.LEDGER_DB.prepare("INSERT INTO trade_lifecycle (trade_id,uid,entry_session,entry_time,exit_session,exit_time,strategy_id,strategy_version,holdout_fingerprint,context,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) ON CONFLICT(trade_id) DO UPDATE SET exit_session=excluded.exit_session,exit_time=excluded.exit_time,strategy_id=COALESCE(excluded.strategy_id,trade_lifecycle.strategy_id),strategy_version=COALESCE(excluded.strategy_version,trade_lifecycle.strategy_version),holdout_fingerprint=COALESCE(excluded.holdout_fingerprint,trade_lifecycle.holdout_fingerprint),context=COALESCE(excluded.context,trade_lifecycle.context),updated_at=excluded.updated_at WHERE trade_lifecycle.uid=excluded.uid")
        .bind(lifecycle.tradeId,auth.uid,lifecycle.entrySession,Date.parse(lifecycle.entryTime),lifecycle.exitSession,lifecycle.exitTime?Date.parse(lifecycle.exitTime):null,body.trade?.strategyId||null,body.trade?.strategyVersion||null,body.trade?.holdoutFingerprint||null,body.trade?.context?JSON.stringify(body.trade.context):null,Date.now()).run();
      return json({ok:true,lifecycle,persisted:true},200,cors);
    } catch(e) { return error(503,"lifecycle_persistence_unavailable"); }
  }
  if(body.action==="budget") {
    if(!env.LEDGER_DB?.prepare) return error(503,"experiment_persistence_unavailable");
    try {
      const active=await env.LEDGER_DB.prepare("SELECT COUNT(*) AS count FROM strategy_experiment_versions v WHERE v.uid=?1 AND v.session=?2 AND v.stage IN ('proposed','training','validation') AND v.created_at>?3 AND NOT EXISTS (SELECT 1 FROM strategy_experiments e WHERE e.uid=v.uid AND e.session=v.session AND e.strategy_id=v.strategy_id AND e.strategy_version=v.strategy_version AND e.holdout_fingerprint=v.holdout_fingerprint AND e.status='approve_paper') AND NOT EXISTS (SELECT 1 FROM strategy_rejections r WHERE r.uid=v.uid AND r.session=v.session AND r.strategy_id=v.strategy_id AND r.strategy_version=v.strategy_version AND r.holdout_fingerprint=v.holdout_fingerprint)")
        .bind(auth.uid,session,Date.now()-7*86400000).first();
      const n=Number(active?.count||0);
      return json({ok:true,allowed:n<3,active:n,max:3,reason:n<3?null:"experiment_budget_exhausted"},200,cors);
    } catch(e) { return error(503,"experiment_persistence_unavailable"); }
  }
  return error(400,"unsupported_critic_action");
}
/** Audit trail: stored evidence-family ballots, active rejections and reinstatements for the signed-in user. */
export async function onRequestGet({request,env}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit("critic-audit:"+clientKey(request),30,60000)) return error(429,"rate_limited");
  const auth=await requireUser(request,env); if(auth.error) return error(401,auth.error);
  if(!env.LEDGER_DB?.prepare) return error(503,"critic_persistence_unavailable");
  const url=new URL(request.url), strategyId=url.searchParams.get("strategyId");
  const limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit"))||50));
  try {
    const q=strategyId?" AND strategy_id=?2":"";
    const bind=(st)=>strategyId?st.bind(auth.uid,strategyId,limit):st.bind(auth.uid,limit);
    const lim=strategyId?"?3":"?2";
    const reviews=await bind(env.LEDGER_DB.prepare("SELECT client_order_id,mode,session,strategy_id,strategy_version,symbol,direction,decision,enforced,ballot_hash,ballot,checks,created_at FROM critic_order_reviews WHERE uid=?1"+q+" ORDER BY created_at DESC LIMIT "+lim)).all();
    const rejections=await bind(env.LEDGER_DB.prepare("SELECT session,strategy_id,strategy_version,reason,created_at FROM strategy_rejections WHERE uid=?1"+q+" ORDER BY created_at DESC LIMIT "+lim)).all();
    const reinstatements=await bind(env.LEDGER_DB.prepare("SELECT session,strategy_id,strategy_version,reason,created_at FROM strategy_reinstatements WHERE uid=?1"+q+" ORDER BY created_at DESC LIMIT "+lim)).all();
    const parse=(r)=>({...r,ballot:safe(r.ballot),checks:safe(r.checks)});
    return json({ok:true,reviews:(reviews.results||[]).map(parse),rejections:rejections.results||[],reinstatements:reinstatements.results||[]},200,cors);
  } catch(e) { return error(503,"critic_persistence_unavailable"); }
}
const safe=(t)=>{try{return JSON.parse(t)}catch{return null}};
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
