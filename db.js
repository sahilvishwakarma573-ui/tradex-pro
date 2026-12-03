import pg from 'pg';import fs from 'node:fs/promises';const {Pool}=pg;
export const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes('sslmode=require')?{rejectUnauthorized:false}:undefined});
export async function initDb(){if(!process.env.DATABASE_URL)throw Error('DATABASE_URL is required');await pool.query(await fs.readFile(new URL('./schema.sql',import.meta.url),'utf8'));}
