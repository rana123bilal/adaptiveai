import { readSupabaseConfig } from '@adaptiveai/shared';

export interface Env {
  ALLOWED_ORIGINS?: string;
  DEMO_ENABLED?: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  HISTORY_WRITE_KEY?: string;
}

export function readConfig(env: Env) {
  return {
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    supabase: readSupabaseConfig(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY),
    historyWriteKey:
      env.HISTORY_WRITE_KEY && /^[0-9a-f]{64}$/.test(env.HISTORY_WRITE_KEY)
        ? env.HISTORY_WRITE_KEY
        : undefined,
    // This switch only enables the scripted adapter. It never selects a live model.
    demoEnabled: env.DEMO_ENABLED === 'true',
  };
}

export type AppConfig = ReturnType<typeof readConfig>;
