import Fastify from 'fastify';
import helmet from '@fastify/helmet';
const app=Fastify({logger:true,trustProxy:true,bodyLimit:65536});
const port=Number(process.env.PORT??8080),host=process.env.HOST??'0.0.0.0',version=process.env.APP_VERSION??'0.1.0';
await app.register(helmet,{contentSecurityPolicy:false});
app.get('/health',async()=>({status:'ok' as const,service:'jp-sigma-api',version,timestamp:new Date().toISOString()}));
app.get('/ready',async(_request,reply)=>reply.code(503).send({status:'not_ready',reason:'Authentication and durable persistence adapters are not configured'}));
app.setNotFoundHandler(async(_request,reply)=>reply.code(404).send({error:'not_found'}));
try{await app.listen({port,host})}catch(error){app.log.error(error);process.exit(1)}
