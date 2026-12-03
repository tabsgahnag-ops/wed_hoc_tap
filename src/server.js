import express from 'express';
import { randomBytes } from 'node:crypto';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool, audit } from './db.js';
import { COOKIE_NAME, cookieOptions, originGuard } from './security.js';
import { createSession, hashPassword, publicUser, requireAuth, requireRole, requireVerified, verifyPassword } from './auth.js';
import { testAIConnection, tutorReply } from './ai.js';
import { calculateAge, hashInvitationCode, registrationState } from './account-verification.js';
const app = express();
const publicDir=resolve(dirname(fileURLToPath(import.meta.url)),'../public');
if (config.TRUST_PROXY !== '0') app.set('trust proxy', Number(config.TRUST_PROXY));
app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' }, contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'","'unsafe-inline'"], styleSrc: ["'self'","'unsafe-inline'"], imgSrc: ["'self'",'data:'], fontSrc: ["'self'",'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"] } } }));
app.use(express.json({ limit: '32kb', type: 'application/json' }));
app.use(cookieParser());
app.use((req,res,next) => { if (req.method === 'OPTIONS') return res.sendStatus(204); next(); });
app.use(originGuard);
app.use(express.static(publicDir,{dotfiles:'deny',index:false,maxAge:0}));
app.get('/',(_req,res)=>res.sendFile(resolve(publicDir,'index.html')));
const loginLimit = rateLimit({ windowMs: 15*60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'too_many_attempts' } });
const registerLimit = rateLimit({ windowMs: 60*60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'too_many_attempts' } });
const emailSchema = z.string().trim().email().max(254).transform(x => x.toLowerCase());
const passSchema = z.string().min(12).max(128);
const registerSchema = z.object({
  accountType: z.enum(['STUDENT','TEACHER']), email: emailSchema, password: passSchema,
  displayName: z.string().trim().min(1).max(80), birthDate: z.string().date(),
  schoolName: z.string().trim().min(1).max(160), gradeLevel: z.string().trim().max(40).optional().default(''),
  guardianEmail: emailSchema.optional(), guardianConsent: z.boolean().optional().default(false),
  teacherSubject: z.string().trim().max(100).optional().default(''), invitationCode: z.string().trim().min(8).max(100).optional()
}).strict().superRefine((v,ctx)=>{
  const age=calculateAge(v.birthDate);
  if(age===null)ctx.addIssue({code:'custom',path:['birthDate'],message:'invalid_birth_date'});
  if(v.accountType==='STUDENT'&&age<18&&(!v.guardianEmail||!v.guardianConsent))ctx.addIssue({code:'custom',path:['guardianConsent'],message:'guardian_consent_required'});
  if(v.accountType==='TEACHER'&&age!==null&&age<18)ctx.addIssue({code:'custom',path:['birthDate'],message:'teacher_must_be_adult'});
  if(v.accountType==='TEACHER'&&!v.invitationCode)ctx.addIssue({code:'custom',path:['invitationCode'],message:'teacher_invitation_required'});
  if(v.accountType==='STUDENT'&&!v.gradeLevel)ctx.addIssue({code:'custom',path:['gradeLevel'],message:'grade_required'});
  if(v.accountType==='TEACHER'&&!v.teacherSubject)ctx.addIssue({code:'custom',path:['teacherSubject'],message:'subject_required'});
});
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict();
app.get('/api/v1/health', async (_req,res) => { try { await pool.query('SELECT 1'); res.json({ status:'ok', database:'ok' }); } catch { res.status(503).json({ status:'unavailable' }); } });
const aiLimit=rateLimit({windowMs:60_000,limit:8,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'too_many_ai_requests'}});
const aiConnectionLimit=rateLimit({windowMs:60*60_000,limit:3,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'too_many_ai_connection_checks'}});
const aiInput=z.object({mode:z.enum(['vocabulary','grammar','writing','conversation','quiz']),prompt:z.string().trim().min(1).max(3000)}).strict();
app.post('/api/v1/ai/tutor',requireAuth,requireVerified,aiLimit,async(req,res,next)=>{
  try {const input=aiInput.parse(req.body);const result=await tutorReply({userId:req.user.id,...input});res.status(result.status).json(result.body)}catch(e){next(e)}
});
app.post('/api/v1/admin/ai-connection-check',requireAuth,requireRole('SUPER_ADMIN','ADMIN'),aiConnectionLimit,async(_req,res)=>res.json(await testAIConnection()));
app.post('/api/v1/auth/register', registerLimit, async (req,res,next) => {
  try {
    if (!config.ALLOW_PUBLIC_REGISTRATION) return res.status(403).json({ error:'registration_disabled' });
    const input = registerSchema.parse(req.body);
    const hash = await hashPassword(input.password);
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      let invitationId=null;
      if(input.accountType==='TEACHER'){
        const codeHash=hashInvitationCode(input.invitationCode);
        const invitation=await client.query('SELECT id FROM teacher_invitation WHERE code_hash=$1 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE',[codeHash]);
        if(!invitation.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'invalid_teacher_invitation'})}
        invitationId=invitation.rows[0].id;
      }
      const state=registrationState(input.accountType,input.birthDate);
      const minor=state.verificationStatus==='PENDING_GUARDIAN';
      const result=await client.query(`INSERT INTO app_user(email,display_name,password_hash,role,birth_date,school_name,grade_level,guardian_email,teacher_subject,requested_role,verification_status,verification_method,verified_at)
        VALUES($1,$2,$3,'STUDENT',$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $10='VERIFIED' THEN now() ELSE NULL END) RETURNING id`,
        [input.email,input.displayName,hash,input.birthDate,input.schoolName,input.accountType==='STUDENT'?input.gradeLevel:null,minor?input.guardianEmail:null,input.accountType==='TEACHER'?input.teacherSubject:null,state.requestedRole,state.verificationStatus,state.verificationMethod]);
      if(invitationId)await client.query('UPDATE teacher_invitation SET redeemed_by=$1,redeemed_at=now() WHERE id=$2',[result.rows[0].id,invitationId]);
      await client.query('COMMIT');
      await createSession(result.rows[0].id,req,res);
      res.status(201).json({user:await publicUser(result.rows[0].id)});
    } catch(e) { await client.query('ROLLBACK').catch(()=>{}); throw e; } finally { client.release(); }
  } catch(e) { if (e.code === '23505') return res.status(409).json({ error:'account_already_exists' }); next(e); }
});
app.post('/api/v1/auth/login', loginLimit, async (req,res,next) => {
  try {
    const input = loginSchema.parse(req.body);
    const r = await pool.query('SELECT id,password_hash FROM app_user WHERE email=$1 AND is_locked=false',[input.email]);
    const match = r.rowCount ? await verifyPassword(input.password,r.rows[0].password_hash) : false;
    if (!match) return res.status(401).json({ error:'invalid_credentials' });
    await createSession(r.rows[0].id,req,res);
    res.json({ user: await publicUser(r.rows[0].id) });
  } catch(e) { next(e); }
});
app.get('/api/v1/auth/me', requireAuth, (req,res) => res.json({ user: req.user }));
app.patch('/api/v1/auth/profile',requireAuth,async(req,res,next)=>{try{const p=z.object({displayName:z.string().trim().min(1).max(80),schoolName:z.string().trim().min(1).max(160),gradeLevel:z.string().trim().max(40).optional(),teacherSubject:z.string().trim().max(100).optional()}).strict().parse(req.body);const r=await pool.query('UPDATE app_user SET display_name=$1,school_name=$2,grade_level=CASE WHEN requested_role=\'STUDENT\' THEN $3 ELSE grade_level END,teacher_subject=CASE WHEN requested_role=\'TEACHER\' THEN $4 ELSE teacher_subject END,updated_at=now() WHERE id=$5 RETURNING id',[p.displayName,p.schoolName,p.gradeLevel||null,p.teacherSubject||null,req.user.id]);await audit(req.user.id,'account.profile_updated',req.user.id);res.json({user:await publicUser(r.rows[0].id)})}catch(e){next(e)}});
app.delete('/api/v1/auth/account',requireAuth,async(req,res,next)=>{const client=await pool.connect();try{const {password}=z.object({password:z.string().min(1).max(128)}).strict().parse(req.body);const stored=await client.query('SELECT password_hash,role FROM app_user WHERE id=$1',[req.user.id]);if(!stored.rowCount||!(await verifyPassword(password,stored.rows[0].password_hash)))return res.status(401).json({error:'invalid_credentials'});if(['ADMIN','SUPER_ADMIN','EDITOR'].includes(stored.rows[0].role))return res.status(409).json({error:'admin_account_deletion_requires_owner'});await client.query('BEGIN');await audit(req.user.id,'account.deleted',req.user.id,{},client);await client.query('DELETE FROM app_user WHERE id=$1',[req.user.id]);await client.query('COMMIT');res.clearCookie(COOKIE_NAME,{...cookieOptions,maxAge:undefined});res.sendStatus(204)}catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)}finally{client.release()}});
app.post('/api/v1/auth/logout', requireAuth, async (req,res,next) => {
  try { await pool.query('UPDATE user_session SET revoked_at=now() WHERE id=$1',[req.user.sessionId]); res.clearCookie(COOKIE_NAME,{...cookieOptions,maxAge:undefined}); res.sendStatus(204); } catch(e) { next(e); }
});
app.get('/api/v1/auth/sessions', requireAuth, async (req,res,next) => {
  try { const r=await pool.query('SELECT id,created_at AS "createdAt",expires_at AS "expiresAt",user_agent AS "userAgent",(id=$2) AS current FROM user_session WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC',[req.user.id,req.user.sessionId]);res.json({sessions:r.rows}); } catch(e){next(e)}
});
app.delete('/api/v1/auth/sessions/:id', requireAuth, async (req,res,next) => {
  try { const r=await pool.query('UPDATE user_session SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id',[req.params.id,req.user.id]); if(!r.rowCount)return res.sendStatus(404);if(req.params.id===req.user.sessionId){res.clearCookie(COOKIE_NAME,{...cookieOptions,maxAge:undefined})}res.sendStatus(204); } catch(e){next(e)}
});
app.get('/api/v1/vocabulary/custom',async(_req,res,next)=>{try{const r=await pool.query('SELECT id::text,unit,word,meaning_vi AS meaning,ipa,example_en AS example,true AS custom FROM admin_vocabulary_word WHERE archived_at IS NULL ORDER BY unit,word');res.json({items:r.rows})}catch(e){next(e)}});
const vocabularyQuery=z.object({unit:z.coerce.number().int().min(1).max(10).optional(),search:z.string().trim().min(1).max(100).optional(),limit:z.coerce.number().int().min(1).max(200).default(50),offset:z.coerce.number().int().min(0).default(0)});
app.get('/api/v1/vocabulary', async (req,res,next) => {
  try {
    const q=vocabularyQuery.parse(req.query), values=[], filters=[];
    if(q.unit){values.push(q.unit);filters.push(`unit=$${values.length}`)}
    if(q.search){values.push(`%${q.search}%`);filters.push(`(word ILIKE $${values.length} OR meaning_vi ILIKE $${values.length})`)}
    const where=filters.length?`WHERE ${filters.join(' AND ')}`:'';
    const count=await pool.query(`SELECT count(*)::int AS total FROM vocabulary_word ${where}`,values);
    const pageValues=[...values,q.limit,q.offset];
    const rows=await pool.query(`SELECT id,unit,position,word,meaning_vi AS "meaning",ipa,example_en AS "example" FROM vocabulary_word ${where} ORDER BY unit,position LIMIT $${values.length+1} OFFSET $${values.length+2}`,pageValues);
    res.json({items:rows.rows,total:count.rows[0].total,limit:q.limit,offset:q.offset,source:'v2-original'});
  } catch(e){next(e)}
});
app.get('/api/v1/vocabulary/:id', async (req,res,next) => {
  try {const r=await pool.query('SELECT id,unit,position,word,meaning_vi AS "meaning",ipa,example_en AS "example" FROM vocabulary_word WHERE id=$1',[req.params.id]);if(!r.rowCount)return res.sendStatus(404);res.json({item:r.rows[0],source:'v2-original'});}catch(e){next(e)}
});
app.get('/api/v1/admin/users', requireAuth, requireRole('SUPER_ADMIN','ADMIN'), async (req,res,next) => {
  try {
    const q=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).default(0),search:z.string().trim().max(100).optional()}).parse(req.query);
    const term=q.search||null;
    const r=await pool.query(`SELECT id,email,display_name AS "displayName",role,is_locked AS "isLocked",created_at AS "createdAt",school_name AS "schoolName",grade_level AS "gradeLevel",guardian_email AS "guardianEmail",teacher_subject AS "teacherSubject",requested_role AS "requestedRole",verification_status AS "verificationStatus",verification_method AS "verificationMethod" FROM app_user WHERE ($1::text IS NULL OR position(lower($1) in lower(email))>0 OR position(lower($1) in lower(display_name))>0) ORDER BY CASE WHEN verification_status LIKE 'PENDING%' THEN 0 ELSE 1 END,created_at DESC LIMIT $2 OFFSET $3`,[term,q.limit,q.offset]);
    res.json({users:r.rows,limit:q.limit,offset:q.offset});
  } catch(e){next(e)}
});
app.patch('/api/v1/admin/users/:id/role', requireAuth, requireRole('SUPER_ADMIN'), async (req,res,next) => {
  const client=await pool.connect();
  try {
    const {role}=z.object({role:z.enum(['SUPER_ADMIN','ADMIN','EDITOR','STUDENT'])}).strict().parse(req.body);
    if(req.params.id===req.user.id&&role!=='SUPER_ADMIN')return res.status(409).json({error:'cannot_demote_self'});
    await client.query('BEGIN');
    await client.query('LOCK TABLE app_user IN SHARE ROW EXCLUSIVE MODE');
    const current=await client.query('SELECT role FROM app_user WHERE id=$1',[req.params.id]);
    if(!current.rowCount){await client.query('ROLLBACK');return res.sendStatus(404)}
    if(current.rows[0].role==='SUPER_ADMIN'&&role!=='SUPER_ADMIN'){
      const admins=await client.query("SELECT count(*)::int AS n FROM app_user WHERE role='SUPER_ADMIN'");
      if(admins.rows[0].n<=1){await client.query('ROLLBACK');return res.status(409).json({error:'cannot_demote_last_super_admin'})}
    }
    const updated=await client.query('UPDATE app_user SET role=$1,updated_at=now() WHERE id=$2 RETURNING id,role',[role,req.params.id]);
    await audit(req.user.id,'user.role_changed',req.params.id,{role},client);
    await client.query('COMMIT');
    res.json({user:updated.rows[0]});
  } catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)} finally{client.release()}
});
app.post('/api/v1/admin/teacher-invitations',requireAuth,requireRole('SUPER_ADMIN','ADMIN'),async(req,res,next)=>{try{const {expiresInDays}=z.object({expiresInDays:z.number().int().min(1).max(30).default(7)}).strict().parse(req.body);const code=randomBytes(24).toString('base64url');await pool.query('INSERT INTO teacher_invitation(code_hash,created_by,expires_at) VALUES($1,$2,now()+($3 * interval \'1 day\'))',[hashInvitationCode(code),req.user.id,expiresInDays]);await audit(req.user.id,'teacher.invitation_created',null,{expiresInDays});res.status(201).json({code,expiresInDays,note:'Mã chỉ hiển thị lần này. Chia sẻ riêng cho giáo viên được mời.'})}catch(e){next(e)}});
app.post('/api/v1/admin/users/:id/verification',requireAuth,requireRole('SUPER_ADMIN','ADMIN'),async(req,res,next)=>{const client=await pool.connect();try{const input=z.object({decision:z.enum(['APPROVE','REJECT']),method:z.enum(['PARENT_CONFIRMED','SCHOOL_CONFIRMED','ADMIN_REVIEW'])}).strict().parse(req.body);await client.query('BEGIN');const found=await client.query('SELECT requested_role,verification_status FROM app_user WHERE id=$1 FOR UPDATE',[req.params.id]);if(!found.rowCount){await client.query('ROLLBACK');return res.sendStatus(404)}const u=found.rows[0];if(!['PENDING_GUARDIAN','PENDING_ADMIN'].includes(u.verification_status)){await client.query('ROLLBACK');return res.status(409).json({error:'account_not_pending'})}if(input.decision==='APPROVE'&&((u.verification_status==='PENDING_GUARDIAN'&&!['PARENT_CONFIRMED','SCHOOL_CONFIRMED'].includes(input.method))||(u.verification_status==='PENDING_ADMIN'&&input.method!=='ADMIN_REVIEW'))){await client.query('ROLLBACK');return res.status(400).json({error:'verification_method_mismatch'})}const role=input.decision==='APPROVE'&&u.requested_role==='TEACHER'?'TEACHER':'STUDENT';const status=input.decision==='APPROVE'?'VERIFIED':'REJECTED';await client.query('UPDATE app_user SET role=$1,verification_status=$2,verification_method=$3,verified_at=CASE WHEN $2=\'VERIFIED\' THEN now() ELSE NULL END,updated_at=now() WHERE id=$4',[role,status,input.method,req.params.id]);await audit(req.user.id,input.decision==='APPROVE'?'user.verification_approved':'user.verification_rejected',req.params.id,{requestedRole:u.requested_role,method:input.method},client);await client.query('COMMIT');res.json({user:await publicUser(req.params.id)})}catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)}finally{client.release()}});
app.patch('/api/v1/admin/users/:id/lock', requireAuth, requireRole('SUPER_ADMIN','ADMIN'), async (req,res,next) => {
  const client=await pool.connect();
  try {
    const {locked}=z.object({locked:z.boolean()}).strict().parse(req.body);
    if(req.params.id===req.user.id&&locked)return res.status(409).json({error:'cannot_lock_self'});
    await client.query('BEGIN');
    const updated=await client.query(`UPDATE app_user SET is_locked=$1,updated_at=now() WHERE id=$2 AND ($1=false OR role <> 'SUPER_ADMIN') RETURNING id,is_locked AS "isLocked"`,[locked,req.params.id]);
    if(!updated.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'user_not_found_or_protected'})}
    await audit(req.user.id,locked?'user.locked':'user.unlocked',req.params.id,{},client);
    await client.query('COMMIT');
    res.json({user:updated.rows[0]});
  } catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)} finally{client.release()}
});

const adminContentRoles=requireRole('SUPER_ADMIN','ADMIN','EDITOR');
const wordInput=z.object({unit:z.coerce.number().int().min(1).max(10),word:z.string().trim().min(1).max(120),meaning:z.string().trim().min(1).max(500),ipa:z.string().trim().max(120).default(''),example:z.string().trim().max(1000).default('')}).strict();
const questionInput=z.object({unit:z.coerce.number().int().min(1).max(10),question:z.string().trim().min(1).max(1000),answer:z.string().trim().min(1).max(500),options:z.array(z.string().trim().min(1).max(300)).max(10).default([]),explanation:z.string().trim().max(2000).default('')}).strict();
app.get('/api/v1/admin/vocabulary',requireAuth,adminContentRoles,async(_req,res,next)=>{try{const r=await pool.query('SELECT id,unit,word,meaning_vi AS meaning,ipa,example_en AS example,created_at AS "createdAt" FROM admin_vocabulary_word WHERE archived_at IS NULL ORDER BY unit,word');res.json({items:r.rows})}catch(e){next(e)}});
app.post('/api/v1/admin/vocabulary',requireAuth,adminContentRoles,async(req,res,next)=>{try{const v=wordInput.parse(req.body);const r=await pool.query('INSERT INTO admin_vocabulary_word(unit,word,meaning_vi,ipa,example_en,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,unit,word,meaning_vi AS meaning,ipa,example_en AS example',[v.unit,v.word,v.meaning,v.ipa||null,v.example||null,req.user.id]);await audit(req.user.id,'content.vocabulary_created',null,{unit:v.unit,word:v.word});res.status(201).json({item:r.rows[0]})}catch(e){if(e.code==='23505')return res.status(409).json({error:'vocabulary_word_exists'});next(e)}});
app.patch('/api/v1/admin/vocabulary/:id',requireAuth,adminContentRoles,async(req,res,next)=>{try{const v=wordInput.parse(req.body);const r=await pool.query('UPDATE admin_vocabulary_word SET unit=$1,word=$2,meaning_vi=$3,ipa=$4,example_en=$5,updated_at=now() WHERE id=$6 AND archived_at IS NULL RETURNING id,unit,word,meaning_vi AS meaning,ipa,example_en AS example',[v.unit,v.word,v.meaning,v.ipa||null,v.example||null,req.params.id]);if(!r.rowCount)return res.sendStatus(404);await audit(req.user.id,'content.vocabulary_updated',null,{id:req.params.id});res.json({item:r.rows[0]})}catch(e){if(e.code==='23505')return res.status(409).json({error:'vocabulary_word_exists'});next(e)}});
app.delete('/api/v1/admin/vocabulary/:id',requireAuth,adminContentRoles,async(req,res,next)=>{try{const r=await pool.query('UPDATE admin_vocabulary_word SET archived_at=now(),updated_at=now() WHERE id=$1 AND archived_at IS NULL RETURNING id',[req.params.id]);if(!r.rowCount)return res.sendStatus(404);await audit(req.user.id,'content.vocabulary_archived',null,{id:req.params.id});res.sendStatus(204)}catch(e){next(e)}});
app.get('/api/v1/admin/questions',requireAuth,adminContentRoles,async(_req,res,next)=>{try{const r=await pool.query('SELECT id,unit,question,answer,options,explanation,created_at AS "createdAt" FROM admin_quiz_question WHERE archived_at IS NULL ORDER BY unit,created_at DESC');res.json({items:r.rows})}catch(e){next(e)}});
app.post('/api/v1/admin/questions',requireAuth,adminContentRoles,async(req,res,next)=>{try{const q=questionInput.parse(req.body);const r=await pool.query('INSERT INTO admin_quiz_question(unit,question,answer,options,explanation,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,unit,question,answer,options,explanation',[q.unit,q.question,q.answer,JSON.stringify(q.options),q.explanation,req.user.id]);await audit(req.user.id,'content.question_created',null,{unit:q.unit});res.status(201).json({item:r.rows[0]})}catch(e){if(e.code==='23505')return res.status(409).json({error:'question_exists'});next(e)}});
app.delete('/api/v1/admin/questions/:id',requireAuth,adminContentRoles,async(req,res,next)=>{try{const r=await pool.query('UPDATE admin_quiz_question SET archived_at=now(),updated_at=now() WHERE id=$1 AND archived_at IS NULL RETURNING id',[req.params.id]);if(!r.rowCount)return res.sendStatus(404);await audit(req.user.id,'content.question_archived',null,{id:req.params.id});res.sendStatus(204)}catch(e){next(e)}});
app.get('/api/v1/admin/ai-usage',requireAuth,requireRole('SUPER_ADMIN','ADMIN'),async(_req,res,next)=>{try{const r=await pool.query('SELECT u.id,u.display_name AS "displayName",u.email,COALESCE(sum(a.request_count),0)::int AS requests,COALESCE(sum(a.input_tokens),0)::bigint AS "inputTokens",COALESCE(sum(a.output_tokens),0)::bigint AS "outputTokens",max(a.usage_day) AS "lastUsed" FROM app_user u LEFT JOIN ai_daily_usage a ON a.user_id=u.id AND a.usage_day>=current_date-29 GROUP BY u.id ORDER BY requests DESC,u.display_name LIMIT 100');res.json({users:r.rows,periodDays:30})}catch(e){next(e)}});
app.get('/api/v1/admin/backup',requireAuth,requireRole('SUPER_ADMIN','ADMIN'),async(_req,res,next)=>{try{const [words,questions]=await Promise.all([pool.query('SELECT unit,word,meaning_vi AS meaning,ipa,example_en AS example FROM admin_vocabulary_word WHERE archived_at IS NULL ORDER BY unit,word'),pool.query('SELECT unit,question,answer,options,explanation FROM admin_quiz_question WHERE archived_at IS NULL ORDER BY unit,created_at')]);res.json({format:'thien-bao-admin-content-v1',createdAt:new Date().toISOString(),vocabulary:words.rows,questions:questions.rows})}catch(e){next(e)}});
app.post('/api/v1/admin/backup/restore',requireAuth,requireRole('SUPER_ADMIN'),async(req,res,next)=>{const client=await pool.connect();try{const data=z.object({format:z.literal('thien-bao-admin-content-v1'),vocabulary:z.array(wordInput).max(5000).default([]),questions:z.array(questionInput).max(5000).default([])}).strict().parse(req.body);await client.query('BEGIN');let words=0,questions=0;for(const v of data.vocabulary){const r=await client.query('INSERT INTO admin_vocabulary_word(unit,word,meaning_vi,ipa,example_en,created_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id',[v.unit,v.word,v.meaning,v.ipa||null,v.example||null,req.user.id]);words+=r.rowCount}for(const q of data.questions){const r=await client.query('INSERT INTO admin_quiz_question(unit,question,answer,options,explanation,created_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id',[q.unit,q.question,q.answer,JSON.stringify(q.options),q.explanation,req.user.id]);questions+=r.rowCount}await audit(req.user.id,'content.backup_restored',null,{words,questions},client);await client.query('COMMIT');res.json({added:{words,questions},note:'Original vocabulary was not changed.'})}catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)}finally{client.release()}});
app.get('/api/v1/admin/audit-log', requireAuth, requireRole('SUPER_ADMIN'), async (req,res,next) => {try{const {limit}=z.object({limit:z.coerce.number().int().min(1).max(200).default(50)}).parse(req.query);const r=await pool.query('SELECT id,actor_id AS "actorId",action,target_user_id AS "targetUserId",details,created_at AS "createdAt" FROM admin_audit_log ORDER BY id DESC LIMIT $1',[limit]);res.json({events:r.rows})}catch(e){next(e)}});
app.use((req,res)=>res.status(404).json({error:'not_found'}));
app.use((err,_req,res,_next)=>{if(err instanceof z.ZodError)return res.status(400).json({error:'invalid_request',issues:err.issues.map(x=>({path:x.path,message:x.message}))});if(err?.type==='entity.parse.failed')return res.status(400).json({error:'invalid_json'});console.error(err);res.status(500).json({error:'internal_error'});});
const server=app.listen(config.PORT,'0.0.0.0',()=>console.log(`Vocab Pro web app and API listening on ${config.PORT}`));
async function shutdown(){server.close(async()=>{await pool.end();process.exit(0)});setTimeout(()=>process.exit(1),10_000).unref()}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);

