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
function classifyProviderFailure(e){
  const status=Number(e?.status)||0,body=e?.error;
  const details=Array.isArray(body?.details)?body.details.flatMap(x=>[x?.reason,x?.description,x?.metadata?.reason]):[];
  const text=[e?.code,e?.type,e?.message,body?.code,body?.status,body?.message,...details].filter(x=>typeof x==='string'||typeof x==='number').join(' ').toLowerCase();
  let error='provider_error';
  if(/api[_ ]key[_ ]invalid|api key not valid|invalid api key|missing or invalid authorization|authentication credential/.test(text))error='invalid_api_key';
  else if(status===403||/permission_denied|permission denied|service blocked/.test(text))error='permission_denied';
  else if(status===404||/model.*(not found|unsupported|not supported)|unknown model/.test(text))error='model_not_found';
  else if(status===429||/resource_exhausted|rate.?limit|quota/.test(text))error='provider_quota';
  else if(status===400||/invalid_argument|unsupported parameter|unknown name|invalid json/.test(text))error='invalid_request';
  else if(!status)error='network_error';
  const message=({invalid_api_key:'Gemini từ chối API key. Kiểm tra khóa lấy từ Google AI Studio; không dùng khóa OpenAI.',permission_denied:'Gemini nhận yêu cầu nhưng khóa hoặc dự án chưa được cấp quyền gọi API.',model_not_found:'Gemini không nhận model đã cấu hình. Kiểm tra GEMINI_MODEL.',provider_quota:'Gemini đang giới hạn lượt hoặc quota dự án đã hết.',invalid_request:'Gemini trả lỗi 400 cho yêu cầu. Kiểm tra model và cấu hình API.',provider_error:'Gemini trả lỗi máy chủ. Thử lại sau.',network_error:'Backend Render không kết nối được tới Gemini.'})[error];
  const code=typeof e?.code==='string'&&/^[A-Za-z0-9_.-]{1,80}$/.test(e.code)?e.code:null;
  return {error,status:status||null,code,message};
}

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
    const failure=classifyProviderFailure(e);
    console.error('Gemini connection check failed',{status:failure.status,code:failure.code,category:failure.error});
    return {...result,ok:false,...failure};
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
    const failure=classifyProviderFailure(e);
    console.error('AI Tutor request failed',{provider:config.AI_PROVIDER,status:failure.status,code:failure.code,category:failure.error});
    return {status:502,body:{error:'ai_provider_request_failed',provider:config.AI_PROVIDER,providerError:failure.error,message:failure.message+' Lượt dùng hôm nay vẫn được tính.'}};
  }
}
