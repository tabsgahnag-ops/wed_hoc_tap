import 'dotenv/config';
import { z } from 'zod';
const optionalSecret = z.preprocess(value => typeof value === 'string' && value.trim() === '' ? undefined : value, z.string().trim().min(1).optional());
const schema = z.object({
  NODE_ENV: z.enum(['development','test','production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_ORIGIN: z.string().url().optional(),
  DATABASE_URL: z.string().min(1),
  COOKIE_SECURE: z.string().default('false').transform(v => v === 'true'),
  ALLOW_PUBLIC_REGISTRATION: z.string().default('false').transform(v => v === 'true'),
  TRUST_PROXY: z.string().regex(/^(0|[1-9][0-9]*)$/).default('0'),
  AI_PROVIDER: z.enum(['openai','gemini']).default('openai'),
  OPENAI_API_KEY: optionalSecret,
  OPENAI_MODEL: z.string().min(1).default('gpt-6.2-astra'),
  GEMINI_API_KEY: optionalSecret,
  GEMINI_MODEL: z.string().min(1).default('gemini-3.1-flash-lite'),
  AI_DAILY_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
  AI_ENABLED: z.string().default('false').transform(v => v === 'true')
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
export const config = { ...parsed.data, APP_ORIGIN: parsed.data.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000' };
if (config.NODE_ENV === 'production' && (!config.COOKIE_SECURE || !config.APP_ORIGIN.startsWith('https://'))) {
  throw new Error('Production requires COOKIE_SECURE=true and an HTTPS APP_ORIGIN.');
}
