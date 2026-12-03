import { readFile } from 'node:fs/promises';
import { pool } from './db.js';
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(await readFile(new URL('../db/005_account_verification.sql', import.meta.url), 'utf8'));
  await client.query('COMMIT');
  console.log('Account verification schema applied; existing accounts remain verified.');
} catch (e) {
  await client.query('ROLLBACK');
  console.error(e.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
