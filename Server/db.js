
import pg from 'pg';
import fs from 'node:fs/promises';

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required');
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('sslmode=require')
    ? { rejectUnauthorized: false }
    : undefined,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000
});

pool.on('error', (err) => {
  console.error('Unexpected database error:', err);
});

export async function initDb() {
  const schema = await fs.readFile(
    new URL('./schema.sql', import.meta.url),
    'utf8'
  );

  await pool.query(schema);

  console.log('Neon PostgreSQL database connected successfully');
}
