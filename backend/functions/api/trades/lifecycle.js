import { corsHeaders, error, json, rateLimit, clientKey } from "../../_lib/http.js";
import { requireUser } from "../../_lib/auth.js";
import { makeTradeLifecycle } from "../../_lib/trade-lifecycle.js";

/** Stores a trade's entry and exit session record. */
export async function onRequestPost({request,env}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit("lifecycle:"+clientKey(request),30,60000)) return error(429,"rate_limited");
  const auth=await requireUser(request,env); if(auth.error) return error(401,auth.error);
  let body; try { body=await request.json(); } catch { return error(400,"invalid_json"); }
  if(!body||typeof body!=="object") return error(400,"invalid_json");
    let lifecycle;
    try { lifecycle=makeTradeLifecycle(body.trade||{}); } catch(e) { return error(400,e.message); }
    if(!env.LEDGER_DB?.prepare) return error(503,"lifecycle_persistence_unavailable");
    try {
      await env.LEDGER_DB.prepare("INSERT INTO trade_lifecycle (trade_id,uid,entry_session,entry_time,exit_session,exit_time,strategy_id,strategy_version,holdout_fingerprint,context,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) ON CONFLICT(trade_id) DO UPDATE SET exit_session=excluded.exit_session,exit_time=excluded.exit_time,strategy_id=COALESCE(excluded.strategy_id,trade_lifecycle.strategy_id),strategy_version=COALESCE(excluded.strategy_version,trade_lifecycle.strategy_version),holdout_fingerprint=COALESCE(excluded.holdout_fingerprint,trade_lifecycle.holdout_fingerprint),context=COALESCE(excluded.context,trade_lifecycle.context),updated_at=excluded.updated_at WHERE trade_lifecycle.uid=excluded.uid")
        .bind(lifecycle.tradeId,auth.uid,lifecycle.entrySession,Date.parse(lifecycle.entryTime),lifecycle.exitSession,lifecycle.exitTime?Date.parse(lifecycle.exitTime):null,body.trade?.strategyId||null,body.trade?.strategyVersion||null,null,body.trade?.context?JSON.stringify(body.trade.context):null,Date.now()).run();
      return json({ok:true,lifecycle,persisted:true},200,cors);
    } catch(e) { return error(503,"lifecycle_persistence_unavailable"); }
}
