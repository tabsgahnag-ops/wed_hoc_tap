import pg from 'pg';
import { config } from './config.js';
export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 15, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, application_name: 'thien-bao-vocab-pro-3' });
pool.on('error', err => console.error('Unexpected PostgreSQL pool error', err));
export async function audit(actorId, action, targetId = null, details = {}, executor = pool) {
  await executor.query('INSERT INTO admin_audit_log(actor_id, action, target_user_id, details) VALUES ($1,$2,$3,$4)', [actorId, action, targetId, JSON.stringify(details)]);
}
