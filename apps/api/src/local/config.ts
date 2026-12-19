import { type Env, readConfig } from '../config';
import { DEFAULT_GEMINI_MODEL } from '../providers/gemini';

export interface LocalEnv extends Env {
  LOCAL_GEMINI_ENABLED?: string;
  GEMINI_API_KEY?: string;
  GEMINI_CHAT_MODEL?: string;
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function readLocalConfig(env: LocalEnv) {
  const { allowedOrigins, supabase, historyWriteKey } = readConfig(env);
  const apiKey = env.GEMINI_API_KEY?.trim() ?? '';
  const model = env.GEMINI_CHAT_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const available =
    env.LOCAL_GEMINI_ENABLED === 'true' &&
    apiKey.length > 0 &&
    apiKey.length <= 256 &&
    !/\s/.test(apiKey) &&
    model === DEFAULT_GEMINI_MODEL;
  return {
    available,
    apiKey,
    model: DEFAULT_GEMINI_MODEL,
    allowedOrigins: allowedOrigins.filter(isLoopbackUrl),
    supabase,
    historyWriteKey,
  };
}

export type LocalConfig = ReturnType<typeof readLocalConfig>;
