import {applicationDefault, getApps, initializeApp, type App} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import type {FastifyRequest,FastifyReply} from 'fastify';
let firebaseApp:App|undefined;
function authService(){
 if(!firebaseApp){
  const projectId=process.env.FIREBASE_PROJECT_ID;
  if(!projectId)throw new Error('FIREBASE_PROJECT_ID is required');
  firebaseApp=getApps().length?getApps()[0]!:initializeApp({credential:applicationDefault(),projectId});
 }
 return getAuth(firebaseApp);
}
export interface Principal{uid:string;email?:string;claims:Record<string,unknown>}
declare module 'fastify'{interface FastifyRequest{principal?:Principal}}
export async function authenticate(req:FastifyRequest,reply:FastifyReply){
 const header=req.headers.authorization;
 if(!header?.startsWith('Bearer ')){reply.code(401).send({error:'unauthorized'});return}
 try{
  const decoded=await authService().verifyIdToken(header.slice(7),true);
  if(!decoded.uid){reply.code(401).send({error:'unauthorized'});return}
  req.principal={uid:decoded.uid,...(decoded.email?{email:decoded.email}:{}),claims:decoded as unknown as Record<string,unknown>};
 }catch{reply.code(401).send({error:'invalid_token'})}
}
export function requirePrincipal(req:FastifyRequest):Principal{
 if(!req.principal)throw new Error('Authenticated principal missing');
 return req.principal;
}
