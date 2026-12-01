import OpenAI from 'openai';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';

const client=config.OPENAI_API_KEY?new OpenAI({apiKey:config.OPENAI_API_KEY,timeout:20_000,maxRetries:1}):null;
const modeGuidance={
  vocabulary:'Help explain English words, usage, collocations, and differences between similar words. Label uncertainty and do not invent dictionary facts.',
  grammar:'Explain English grammar clearly with short examples. Correct gently and explain why.',
  writing:'Give age-appropriate feedback on English writing. Point out a few useful corrections and explain them; do not rewrite personal details.',
  conversation:'Run a friendly, age-appropriate English practice conversation. Ask one question at a time. This is text practice only; never claim to assess pronunciation or audio.',
  quiz:'Create or explain English practice questions. Make sure answers are supported and explain uncertainty.'
};
const containsContactInfo=text=>/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(text)||/\+?\d[\d .()\-]{7,}\d/.test(text);

export async function tutorReply({userId,mode,prompt}){
  if(!config.AI_ENABLED || !client) return {status:503,body:{error:'ai_not_configured',message:'AI Tutor chưa được bật hoặc chưa được cấu hình ở máy chủ.'}};
  if(containsContactInfo(prompt)) return {status:400,body:{error:'contact_info_not_allowed',message:'Hãy xóa email hoặc số điện thoại rồi thử lại.'}};
  const incoming=await client.moderations.create({model:'omni-moderation-latest',input:prompt});
  if(incoming.results?.[0]?.flagged) return {status:200,body:{reply:'Mình chưa thể hỗ trợ yêu cầu này. Hãy hỏi về từ vựng, ngữ pháp hoặc luyện viết tiếng Anh nhé.',quota:null}};
  const utcDay=new Date().toISOString().slice(0,10);
  const reserved=await pool.query(`INSERT INTO ai_daily_usage(user_id,usage_day,request_count) VALUES($1,$2,1) ON CONFLICT(user_id,usage_day) DO UPDATE SET request_count=ai_daily_usage.request_count+1,updated_at=now() WHERE ai_daily_usage.request_count<$3 RETURNING request_count`,[userId,utcDay,config.AI_DAILY_LIMIT]);
  if(!reserved.rowCount){
    const usage=await pool.query('SELECT request_count FROM ai_daily_usage WHERE user_id=$1 AND usage_day=$2',[userId,utcDay]);
    return {status:429,body:{error:'daily_ai_limit',limit:config.AI_DAILY_LIMIT,used:usage.rows[0]?.request_count??config.AI_DAILY_LIMIT}};
  }
  const safetyId=createHash('sha256').update(userId).digest('hex');
  try {
    const response=await client.responses.create({
      model:config.OPENAI_MODEL,store:false,max_output_tokens:600,safety_identifier:safetyId,
      input:[
        {role:'developer',content:'You are a careful English tutor for a learning app used by teenagers. Keep content age-appropriate, kind, and focused on English learning. Do not ask for or repeat personal details (full name, address, school, phone, passwords, or private contact information). Do not claim certainty when unsure; say what needs checking. Do not make medical, legal, or other high-stakes judgments. If a user appears in immediate danger, respond briefly and encourage them to contact a trusted adult or local emergency support. Reply in Vietnamese when requested; otherwise use clear, simple English with Vietnamese explanations when helpful. Pronunciation cannot be assessed from text.'},
        {role:'developer',content:`Tutor mode: ${mode}. ${modeGuidance[mode]}`},
        {role:'user',content:prompt}
      ]
    });
    const reply=(response.output_text||'').trim();
    if(!reply) return {status:502,body:{error:'ai_empty_response'}};
    const outgoing=await client.moderations.create({model:'omni-moderation-latest',input:reply});
    if(outgoing.results?.[0]?.flagged) return {status:200,body:{reply:'Mình chưa thể gửi câu trả lời đó. Hãy thử hỏi lại theo hướng học tiếng Anh nhé.',quota:null}};
    await pool.query(`UPDATE ai_daily_usage SET input_tokens=input_tokens+$3,output_tokens=output_tokens+$4,updated_at=now() WHERE user_id=$1 AND usage_day=$2`,[userId,utcDay,response.usage?.input_tokens||0,response.usage?.output_tokens||0]);
    const usage=await pool.query('SELECT request_count FROM ai_daily_usage WHERE user_id=$1 AND usage_day=$2',[userId,utcDay]);
    return {status:200,body:{reply,quota:{limit:config.AI_DAILY_LIMIT,used:usage.rows[0]?.request_count??1,remaining:Math.max(0,config.AI_DAILY_LIMIT-(usage.rows[0]?.request_count??1))}}};
  } catch(e) {
    console.error('AI Tutor request failed',e?.status||'upstream_error');
    return {status:502,body:{error:'ai_temporarily_unavailable',message:'AI đang bận hoặc chưa thể phản hồi. Lượt dùng hôm nay vẫn được tính.'}};
  }
}
