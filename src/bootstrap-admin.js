import { z } from 'zod';
import { pool, audit } from './db.js';
import { hashPassword } from './auth.js';
const input=z.object({BOOTSTRAP_EMAIL:z.string().email().max(254),BOOTSTRAP_PASSWORD:z.string().min(16).max(128),BOOTSTRAP_NAME:z.string().min(1).max(80).default('System administrator')}).safeParse(process.env);
if(!input.success){console.error('Set BOOTSTRAP_EMAIL, BOOTSTRAP_PASSWORD (16+ characters), and optionally BOOTSTRAP_NAME in the environment for this one-time command.');process.exit(1)}
const client=await pool.connect();
try {await client.query('BEGIN');const count=await client.query("SELECT count(*)::int AS n FROM app_user WHERE role='SUPER_ADMIN'");if(count.rows[0].n)throw new Error('A SUPER_ADMIN already exists; bootstrap is one-time and will not add another.');const hash=await hashPassword(input.data.BOOTSTRAP_PASSWORD);const created=await client.query("INSERT INTO app_user(email,display_name,password_hash,role) VALUES($1,$2,$3,'SUPER_ADMIN') RETURNING id",[input.data.BOOTSTRAP_EMAIL.toLowerCase(),input.data.BOOTSTRAP_NAME,hash]);await audit(created.rows[0].id,'system.initial_super_admin_created',created.rows[0].id,{},client);await client.query('COMMIT');console.log('Initial super admin created. Clear the BOOTSTRAP_PASSWORD environment variable now.');}
catch(e){await client.query('ROLLBACK');console.error(e.message);process.exitCode=1}
finally{client.release();await pool.end()}
