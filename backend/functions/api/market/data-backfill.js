import {corsHeaders} from '../../_lib/http.js';
const retired=(request,env)=>new Response(JSON.stringify({ok:false,error:'legacy_fx_backfill_retired',message:'Third-party FX backfill is disabled. Use Bitget GBPUSDUSDT USDT-FUTURES history via /api/market/klines.'}),{status:410,headers:{'content-type':'application/json','cache-control':'no-store',...corsHeaders(request,env)}});
export async function onRequestGet({request,env}){return retired(request,env);}
export async function onRequestPost({request,env}){return retired(request,env);}
export function onRequestOptions({request,env}){return new Response(null,{status:204,headers:corsHeaders(request,env)});}
