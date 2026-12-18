import { requireUser } from '../../_lib/auth.js';
import { corsHeaders, json, error, rateLimit } from '../../_lib/http.js';

/** CFD/spot pair preferences are retained as an API compatibility surface but always disabled. */
export async function onRequestGet({request,env}) {
 const cors=corsHeaders(request,env),auth=await requireUser(request,env);
 if(auth.error)return json({ok:false,error:auth.error},401,cors);
 return json({ok:true,scalping:[],day:[],updatedAt:null,instrumentPolicy:'GBPUSDUSDT_PERPETUAL_ONLY'},200,cors);
}
export async function onRequestPost({request,env}) {
 const cors=corsHeaders(request,env),auth=await requireUser(request,env);
 if(auth.error)return json({ok:false,error:auth.error},401,cors);
 if(!rateLimit('fxps:'+auth.uid,20,60000))return error(429,'rate_limited');
 let body;try{body=await request.json()}catch{return json({ok:false,error:'invalid_json'},400,cors)}
 if(!Array.isArray(body?.scalping)||!Array.isArray(body?.day))return json({ok:false,error:'invalid_forex_pair_selection'},422,cors);
 return json({ok:true,scalping:[],day:[],updatedAt:Date.now(),instrumentPolicy:'GBPUSDUSDT_PERPETUAL_ONLY'},200,cors);
}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
