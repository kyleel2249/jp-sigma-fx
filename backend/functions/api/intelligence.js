import { corsHeaders, error, json, rateLimit, clientKey } from "../_lib/http.js";
import { requireUser } from "../_lib/auth.js";
import { SESSION_POLICIES, evaluateSessionSetup } from "../_lib/session-intelligence.js";
import { composeIntelligence } from "../_lib/intelligence-composer.js";
export async function onRequestGet({request,env}) {
  const cors=corsHeaders(request,env);
  if(!rateLimit("intel:"+clientKey(request),60,60000)) return error(429,"rate_limited");
  const auth=await requireUser(request,env); if(auth.error) return error(401,auth.error);
  const query=new URL(request.url).searchParams;
  const intelligence=await composeIntelligence(env,new Date(),query.getAll("symbol").slice(0,40));
  const session=query.get("session");
  return json({...intelligence,sessionPolicies:SESSION_POLICIES,sessionEvaluation:session?evaluateSessionSetup(session,{}):null},200,cors);
}
export function onRequestOptions({request,env}) { return new Response(null,{status:204,headers:corsHeaders(request,env)}); }
