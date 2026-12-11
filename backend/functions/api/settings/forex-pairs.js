import { requireUser } from '../../_lib/auth.js';
import { withRequiredForexCfdPairs } from '../../_lib/forex-policy.js';
import { corsHeaders, json, error, rateLimit } from '../../_lib/http.js';
// Bitget CFD symbols keep the account-mode suffix (.s, .pro, none for ECN, or another short suffix Bitget may add).
function clean(values){if(!Array.isArray(values))return null;return [...new Set(values.map(x=>{const raw=String(x).trim();const base=raw.split('.')[0].toUpperCase();const suffix=raw.includes('.')?raw.split('.').pop().toLowerCase():'';return suffix?base+'.'+suffix:base;}).filter(x=>/^[A-Z]{6}(?:\.[a-z0-9]{1,6})?$/.test(x)))].slice(0,200);}
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env),auth=await requireUser(request,env);if(auth.error)return json({ok:false,error:auth.error},401,cors);
 if(!env.LEDGER_DB)return json({ok:false,error:'ledger_not_configured'},503,cors);
 try{const row=await env.LEDGER_DB.prepare('SELECT scalp_json,day_json,updated_at FROM user_forex_pair_selection WHERE uid=?1').bind(auth.uid).first();
  return json({ok:true,scalping:withRequiredForexCfdPairs(JSON.parse(row?.scalp_json||'[]')),day:withRequiredForexCfdPairs(JSON.parse(row?.day_json||'[]')),updatedAt:row?.updated_at||null},200,cors);
 }catch{return json({ok:false,error:'forex_pair_selection_migration_required'},503,cors);}
}
export async function onRequestPost({request,env}) {
 const cors=corsHeaders(request,env),auth=await requireUser(request,env);if(auth.error)return json({ok:false,error:auth.error},401,cors);
 if(!rateLimit('fxps:'+auth.uid,20,60000))return error(429,'rate_limited');if(!env.LEDGER_DB)return json({ok:false,error:'ledger_not_configured'},503,cors);
 let body;try{body=await request.json()}catch{return json({ok:false,error:'invalid_json'},400,cors)}
 const cleanScalp=clean(body?.scalping),cleanDay=clean(body?.day);if(!cleanScalp||!cleanDay)return json({ok:false,error:'invalid_forex_pair_selection'},422,cors);
 const scalping=withRequiredForexCfdPairs(cleanScalp),day=withRequiredForexCfdPairs(cleanDay);
 try{const now=Date.now();await env.LEDGER_DB.prepare('INSERT INTO user_forex_pair_selection(uid,scalp_json,day_json,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(uid) DO UPDATE SET scalp_json=excluded.scalp_json,day_json=excluded.day_json,updated_at=excluded.updated_at').bind(auth.uid,JSON.stringify(scalping),JSON.stringify(day),now).run();
  return json({ok:true,scalping,day,updatedAt:now},200,cors);
 }catch{return json({ok:false,error:'forex_pair_selection_migration_required'},503,cors);}
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
