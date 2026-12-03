import OpenAI from 'openai';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';

const useGemini=config.AI_PROVIDER==='gemini';
const apiKey=useGemini?config.GEMINI_API_KEY:config.OPENAI_API_KEY;
const client=apiKey?new OpenAI({
  apiKey,
  ...(useGemini?{baseURL:'https://generativelanguage.googleapis.com/v1beta/openai/'}:{}),
  timeout:20_000,
  maxRetries:1
}):null;
const modeGuidance={
  vocabulary:'Help explain English words, usage, collocations, and differences between similar words. Label uncertainty and do not invent dictionary facts.',
  grammar:'Explain English grammar clearly with short examples. Correct gently and explain why.',
  writing:'Give age-appropriate feedback on English writing. Point out a few useful corrections and explain them; do not rewrite personal details.',
  conversation:'Run a friendly, age-appropriate English practice conversation. Ask one question at a time. This is text practice only; never claim to assess pronunciation or audio.',
  quiz:'Create or explain English practice questions. Make sure answers are supported and explain uncertainty.'
};
const tutorInstructions='You are a careful English tutor for a learning app used by teenagers. Keep content age-appropriate, kind, and focused on English learning. Do not ask for or repeat personal details (full name, address, school, phone, passwords, or private contact information). Do not claim certainty when unsure; say what needs checking. Do not make medical, legal, or other high-stakes judgments. If a user appears in immediate danger, respond briefly and encourage them to contact a trusted adult or local emergency support. Reply in Vietnamese when requested; otherwise use clear, simple English with Vietnamese explanations when helpful. Pronunciation cannot be assessed from text.';
const containsContactInfo=text=>/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(text)||/\+?\d[\d .()\-]{7,}\d/.test(text);

export async function testAIConnection(){
  const provider=config.AI_PROVIDER,model=provider==='gemini'?config.GEMINI_MODEL:config.OPENAI_MODEL;
  const key=provider==='gemini'?config.GEMINI_API_KEY:config.OPENAI_API_KEY;
  const result={provider,model,keyPresent:Boolean(key),aiEnabled:config.AI_ENABLED};
  if(provider!=='gemini')return {...result,ok:false,error:'wrong_provider',message:'Render đang chọn AI_PROVIDER khác gemini.'};
  if(!key)return {...result,ok:false,error:'missing_api_key',message:'Render chưa có GEMINI_API_KEY; thêm key vào Environment rồi khởi động lại dịch vụ.'};
  try{
    const response=await client.chat.completions.create({model:config.GEMINI_MODEL,reasoning_effort:'minimal',messages:[{role:'user',content:'Reply with only the word OK.'}]});
    if(!response.choices?.[0]?.message?.content?.trim())return {...result,ok:false,error:'empty_response',message:'Gemini nhận yêu cầu nhưng không trả nội dung.'};
    return {...result,ok:true,message:'Đã nhận phản hồi thật từ Gemini.'};
  }catch(e){
    const status=Number(e?.status)||0;
    const error=status===401?'invalid_api_key':status===403?'permission_denied':status===404?'model_not_found':status===429?'provider_quota':status===400?'model_or_request_rejected':status?'provider_error':'network_error';
    const message=({invalid_api_key:'Gemini từ chối API key. Kiểm tra key đã đúng, còn hoạt động và thuộc Gemini API.',permission_denied:'API key đã nhận nhưng tài khoản hoặc dự án không có quyền gọi Gemini.',model_not_found:'API key được nhận nhưng Gemini không tìm thấy model này. Kiểm tra GEMINI_MODEL.',provider_quota:'Gemini đã giới hạn lượt hoặc quota của key/dự án đã hết.',model_or_request_rejected:'Gemini từ chối yêu cầu. Kiểm tra GEMINI_MODEL và khả năng hỗ trợ OpenAI-compatible Chat Completions.',provider_error:'Gemini trả lỗi máy chủ. Thử lại sau.',network_error:'Backend Render không kết nối được tới Gemini.'})[error];
    console.error('Gemini connection check failed',{status:status||null,code:typeof e?.code==='string'?e.code:null});
    return {...result,ok:false,error,status:status||null,message};
  }
}

export async function tutorReply({userId,mode,prompt}){
  if(!config.AI_ENABLED) return {status:503,body:{error:'ai_disabled',message:'AI Tutor đang tắt ở máy chủ. Admin cần đặt AI_ENABLED=true sau khi hoàn tất rà soát quyền riêng tư.'}};
  if(!client) return {status:503,body:{error:'ai_provider_key_missing',provider:config.AI_PROVIDER,keyName:useGemini?'GEMINI_API_KEY':'OPENAI_API_KEY',message:`Máy chủ chưa có ${useGemini?'GEMINI_API_KEY':'OPENAI_API_KEY'} cho nhà cung cấp đang chọn.`}};
  if(containsContactInfo(prompt)) return {status:400,body:{error:'contact_info_not_allowed',message:'Hãy xóa email hoặc số điện thoại rồi thử lại.'}};

  // OpenAI moderation is provider-specific; Gemini uses its built-in safety filters.
  if(!useGemini){
    const incoming=await client.moderations.create({model:'omni-moderation-latest',input:prompt});
    if(incoming.results?.[0]?.flagged) return {status:200,body:{reply:'Mình chưa thể hỗ trợ yêu cầu này. Hãy hỏi về từ vựng, ngữ pháp hoặc luyện viết tiếng Anh nhé.',quota:null}};
  }

  const utcDay=new Date().toISOString().slice(0,10);
  const reserved=await pool.query(
    'INSERT INTO ai_daily_usage(user_id,usage_day,request_count) VALUES($1,$2,1) ON CONFLICT(user_id,usage_day) DO UPDATE SET request_count=ai_daily_usage.request_count+1,updated_at=now() WHERE ai_daily_usage.request_count<$3 RETURNING request_count',
    [userId,utcDay,config.AI_DAILY_LIMIT]
  );
  if(!reserved.rowCount){
    const usage=await pool.query('SELECT request_count FROM ai_daily_usage WHERE user_id=$1 AND usage_day=$2',[userId,utcDay]);
    return {status:429,body:{error:'daily_ai_limit',limit:config.AI_DAILY_LIMIT,used:usage.rows[0]?.request_count??config.AI_DAILY_LIMIT}};
  }

  const safetyId=createHash('sha256').update(userId).digest('hex');
  try {
    let reply='';
    let inputTokens=0;
    let outputTokens=0;
    const instructions=tutorInstructions+'\nTutor mode: '+mode+'. '+modeGuidance[mode];

    if(useGemini){
      const response=await client.chat.completions.create({
        model:config.GEMINI_MODEL,
        max_tokens:600,
        messages:[
          {role:'system',content:instructions},
          {role:'user',content:prompt}
        ]
      });
      reply=(response.choices?.[0]?.message?.content||'').trim();
      inputTokens=response.usage?.prompt_tokens||0;
      outputTokens=response.usage?.completion_tokens||0;
    } else {
      const response=await client.responses.create({
        model:config.OPENAI_MODEL,
        store:false,
        max_output_tokens:600,
        safety_identifier:safetyId,
        input:[
          {role:'developer',content:tutorInstructions},
          {role:'developer',content:'Tutor mode: '+mode+'. '+modeGuidance[mode]},
          {role:'user',content:prompt}
        ]
      });
      reply=(response.output_text||'').trim();
      inputTokens=response.usage?.input_tokens||0;
      outputTokens=response.usage?.output_tokens||0;
      if(reply){
        const outgoing=await client.moderations.create({model:'omni-moderation-latest',input:reply});
        if(outgoing.results?.[0]?.flagged) return {status:200,body:{reply:'Mình chưa thể gửi câu trả lời đó. Hãy thử hỏi lại theo hướng học tiếng Anh nhé.',quota:null}};
      }
    }

    if(!reply) return {status:502,body:{error:'ai_empty_response'}};
    await pool.query(
      'UPDATE ai_daily_usage SET input_tokens=input_tokens+$3,output_tokens=output_tokens+$4,updated_at=now() WHERE user_id=$1 AND usage_day=$2',
      [userId,utcDay,inputTokens,outputTokens]
    );
    const usage=await pool.query('SELECT request_count FROM ai_daily_usage WHERE user_id=$1 AND usage_day=$2',[userId,utcDay]);
    return {status:200,body:{reply,quota:{limit:config.AI_DAILY_LIMIT,used:usage.rows[0]?.request_count??1,remaining:Math.max(0,config.AI_DAILY_LIMIT-(usage.rows[0]?.request_count??1))}}};
  } catch(e) {
    console.error('AI Tutor request failed',e?.status||'upstream_error');
    return {status:502,body:{error:'ai_temporarily_unavailable',message:'AI đang bận hoặc chưa thể phản hồi. Lượt dùng hôm nay vẫn được tính.'}};
  }
}
