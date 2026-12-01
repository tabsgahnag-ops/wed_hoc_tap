import { readFile } from 'node:fs/promises';
import { pool } from './db.js';
const client=await pool.connect();
try { const applied=await client.query("SELECT to_regclass('public.app_user') AS exists");if(applied.rows[0].exists)throw new Error('Initial schema already exists; migration runner will not overwrite it.');const sql=await readFile(new URL('../db/001_initial.sql',import.meta.url),'utf8');await client.query(sql);console.log('Initial schema applied.'); }
catch(e){console.error(e.message);process.exitCode=1}
finally{client.release();await pool.end()}
