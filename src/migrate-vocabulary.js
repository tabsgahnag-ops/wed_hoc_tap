import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pool } from './db.js';
const manifest=JSON.parse(await readFile(new URL('../data/legacy-vocabulary-v2.json',import.meta.url),'utf8'));
const client=await pool.connect();
const digest=value=>createHash('sha256').update(value,'utf8').digest('hex');
try {
  const rows=manifest.rows;
  if(rows.length!==manifest.recordCount || digest(JSON.stringify(rows))!==manifest.sha256) throw new Error('Vocabulary manifest count/checksum mismatch; import cancelled.');
  const seenWords=new Set(), seenPositions=new Set();
  for(const r of rows){const key=`${r.unit}\u0000${r.word}`, order=`${r.unit}\u0000${r.position}`;if(!r.id.startsWith('legacy-v2-')||seenWords.has(key)||seenPositions.has(order)||!Number.isInteger(r.unit)||r.unit<1||r.unit>10||!Number.isInteger(r.position)||r.position<1||!r.word||!r.meaning)throw new Error('Vocabulary row validation failed; import cancelled.');seenWords.add(key);seenPositions.add(order)}
  await client.query('BEGIN');
  const exists=await client.query("SELECT to_regclass('public.vocabulary_word') AS name");
  if(!exists.rows[0].name) throw new Error('Run the base schema migration first.');
  const count=await client.query('SELECT count(*)::int AS n FROM vocabulary_word');
  if(count.rows[0].n) throw new Error('Vocabulary table is not empty; import is intentionally one-time and will not overwrite data.');
  await client.query(await readFile(new URL('../db/002_vocabulary.sql',import.meta.url),'utf8'));
  for(const r of rows) await client.query('INSERT INTO vocabulary_word(id,unit,position,word,meaning_vi,ipa,example_en,source_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[r.id,r.unit,r.position,r.word,r.meaning,r.ipa,r.example,r.source]);
  const result=await client.query('SELECT count(*)::int AS n FROM vocabulary_word');
  if(result.rows[0].n!==manifest.recordCount) throw new Error('Imported row count does not match manifest.');
  await client.query('COMMIT');
  console.log(`Imported ${result.rows[0].n} unchanged legacy vocabulary entries.`);
} catch(e) {await client.query('ROLLBACK');console.error(e.message);process.exitCode=1}
finally {client.release();await pool.end()}
