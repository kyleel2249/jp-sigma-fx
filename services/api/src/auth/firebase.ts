import admin from 'firebase-admin';
import type {FastifyRequest,FastifyReply} from 'fastify';
let app:admin.app.App|undefined;
function authApp(){
 if(!admin.apps.length){
  const projectId=process.env.FIREBASE_PROJECT_ID;
  if(!projectId)throw new Error('FIREBASE_PROJECT_ID is required');
  app=admin.initializeApp({credential:admin.credential.applicationDefault(),projectId});
 }else app=admin.app();
 return app;
}
export interface Principal{uid:string;email?:string;claims:Record<string,unknown>}
declare module 'fastify'{interface FastifyRequest{principal?:Principal}}
export async function authenticate(req:FastifyRequest,reply:FastifyReply){
 const header=req.headers.authorization;
 if(!header?.startsWith('Bearer ')){return reply.code(401).send({error:'unauthorized'})}
 try{
  const decoded=await authApp().auth().verifyIdToken(header.slice(7),true);
  if(!decoded.uid||decoded.disabled===true)return reply.code(401).send({error:'unauthorized'});
  req.principal={uid:decoded.uid,...(decoded.email?{email:decoded.email}:{}),claims:decoded as Record<string,unknown>};
 }catch{return reply.code(401).send({error:'invalid_token'})}
}
export function requirePrincipal(req:FastifyRequest):Principal{
 if(!req.principal)throw new Error('Authenticated principal missing');
 return req.principal;
}
