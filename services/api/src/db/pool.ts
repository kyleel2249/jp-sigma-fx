import pg from 'pg';
const {Pool}=pg;
const connectionString=process.env.DATABASE_URL;
export const pool=connectionString?new Pool({
 connectionString,
 max:Number(process.env.PG_POOL_MAX??10),
 idleTimeoutMillis:30000,
 connectionTimeoutMillis:5000,
 ssl:process.env.PGSSL==='disable'?false:{rejectUnauthorized:process.env.PGSSL_INSECURE!=='true'}
}):null;
if(pool) pool.on('error',err=>console.error('PostgreSQL idle client error',err));
export function requirePool(){if(!pool)throw new Error('DATABASE_URL is not configured');return pool;}
