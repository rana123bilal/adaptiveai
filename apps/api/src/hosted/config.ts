import { isUuid } from '@adaptiveai/shared';
import { type Env, readConfig } from '../config';
import type { WorkersAI } from '../workers-ai';

export interface HostedEnv extends Env {
  HOSTED_GEMINI_ENABLED?: string;
  GEMINI_ALLOWED_COUNTRIES?: string;
  GEMINI_API_KEY?: string;
  GEMINI_OWNER_ID?: string;
  TRIAL_ENABLED?: string;
  AI?: WorkersAI;
}

// Always exclude the EEA, Switzerland and the UK, even if a deployment lists them.
// Include separately coded EU territories and deny unknown country markers.
const excluded = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO CH GB AX GF GP MQ YT RE MF XX ZZ'.split(
    ' ',
  ),
);

// A standard Fetch request has no trusted location. Only Workers supply this metadata.
export type EdgeRequest = Request & { readonly cf?: { country?: string; isEUCountry?: unknown } };

export function readHostedConfig(request: EdgeRequest, env: HostedEnv) {
  const config = readConfig(env);
  const ownerId = isUuid(env.GEMINI_OWNER_ID) ? env.GEMINI_OWNER_ID.toLowerCase() : undefined;
  const ai = typeof env.AI?.run === 'function' ? env.AI : undefined;
  const trial = Boolean(
    env.TRIAL_ENABLED === 'true' &&
      ai &&
      config.supabase &&
      config.historyWriteKey &&
      config.allowedOrigins.length,
  );
  const apiKey = env.GEMINI_API_KEY ?? '';
  const countries = (env.GEMINI_ALLOWED_COUNTRIES ?? '').split(',').map((code) => code.trim());
  const configured = Boolean(
    env.HOSTED_GEMINI_ENABLED === 'true' &&
      ownerId &&
      config.supabase &&
      config.historyWriteKey &&
      /^[!-~]{1,256}$/.test(apiKey) &&
      countries.every((code) => /^[A-Z]{2}$/.test(code)),
  );

  // Only the metadata attached by Cloudflare is authoritative here.
  const country = request.cf?.country;
  const eligible = Boolean(
    typeof country === 'string' &&
      !request.cf?.isEUCountry &&
      !excluded.has(country) &&
      countries.includes(country),
  );
  // Choose one account provider from trusted metadata before inspecting the request body.
  const accountAI = !eligible && ownerId && config.supabase && config.historyWriteKey ? ai : undefined;
  return { ...config, ownerId, apiKey, configured, eligible, accountAI, ai, trial };
}

export type HostedConfig = ReturnType<typeof readHostedConfig>;
