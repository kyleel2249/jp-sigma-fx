import { corsHeaders, error, json, rateLimit, clientKey } from "../_lib/http.js";
import { requireUser } from "../_lib/auth.js";
import { scoreValidation, diagnoseTrade, makeTradeLifecycle, validateExperimentBudget } from "../_lib/critic-auditor.js";
const bodyOf=async r=>{try{return await r.json()}catch{return null}};
export async function onRequestPost({request,env}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit("critic:"+clientKey(request),15,60000)) return error(429,"rate_limited");
  const auth=await requireUser(request,env); if(auth.error) return error(401,auth.error);
  const body=await bodyOf(request); if(!body||typeof body!=="object") return error(400,"invalid_json");
  const session=String(body.session||"").toUpperCase();
  if(!["NEW_YORK","LONDON","ASIA"].includes(session)) return error(400,"invalid_session");
  if(body.action==="diagnose") return json({ok:true,session,...diagnoseTrade(body.trade||{})},200,cors);
  if(body.action==="score") {
    const result=scoreValidation(body.metrics||{});
    if(env.LEDGER_DB?.prepare) {
      const strategyId=String(body.strategyId||"unassigned"), version=String(body.strategyVersion||strategyId);
      const fingerprint=String(body.metrics?.holdoutFingerprint||"");
      try {
        await env.LEDGER_DB.prepare("INSERT INTO critic_audits (uid,session,strategy_id,score,decision,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)").bind(auth.uid,session,strategyId,result.score,result.decision,JSON.stringify({metrics:body.metrics||{},result}),Date.now()).run();
        await env.LEDGER_DB.prepare("INSERT INTO strategy_experiments (uid,session,strategy_id,strategy_version,holdout_fingerprint,status,score,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)").bind(auth.uid,session,strategyId,version,fingerprint||null,result.decision,result.score,JSON.stringify({metrics:body.metrics||{},result}),Date.now()).run();
        if(result.decision==="reject"||result.decision==="quarantine") {
          await env.LEDGER_DB.prepare("INSERT OR IGNORE INTO strategy_rejections (uid,session,strategy_id,strategy_version,holdout_fingerprint,reason,payload,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)").bind(auth.uid,session,strategyId,version,fingerprint||null,result.hardFailures.join("; ")||"score_below_approval_threshold",JSON.stringify({metrics:body.metrics||{},result}),Date.now()).run();
        }
      } catch(e) { return error(503,"critic_persistence_unavailable"); }
    }
    return json({ok:true,session,strategyId:body.strategyId||"unassigned",...result},200,cors);
  }
  if(body.action==="lifecycle") {
    try { return json({ok:true,lifecycle:makeTradeLifecycle(body.trade||{})},200,cors); }
    catch(e) { return error(400,e.message); }
  }
  if(body.action==="budget") return json({ok:true,...validateExperimentBudget(body.experiments||[],3)},200,cors);
  return error(400,"unsupported_critic_action");
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
