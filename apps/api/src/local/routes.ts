import {
  type ChatRuntimeResponse,
  type GeminiChatResponse,
  type HealthResponse,
  MAX_GEMINI_BODY_BYTES,
  parseGeminiChatRequest,
} from '@adaptiveai/shared';
import { generateGeminiReply } from '../gemini';
import { type HttpContext, readJson } from '../http';
import type { ChatGenerationInput } from '../providers/provider';
import type { LocalConfig } from './config';
import { LOCAL_SYSTEM_INSTRUCTIONS_V3 } from './instructions';
import type { LocalRequestLimiter } from './limits';

export function localRuntimeResponse(config: LocalConfig, http: HttpContext): Response {
  const body: ChatRuntimeResponse = { mode: 'gemini', available: config.available, model: config.model };
  return http.json(body);
}

export function localHealthResponse(config: LocalConfig, http: HttpContext): Response {
  const body: HealthResponse = {
    service: 'adaptiveai-api',
    status: 'ok',
    stage: 'local-gemini',
    mode: 'gemini',
    dependencies: {
      gemini: config.available ? 'configured' : 'not-configured',
      supabase: config.supabase ? 'configured' : 'not-configured',
    },
  };
  return http.json(body);
}

export async function localChatResponse(
  request: Request,
  config: LocalConfig,
  http: HttpContext,
  limiter: LocalRequestLimiter,
): Promise<Response> {
  if (!config.available) return http.fail(503, 'GEMINI_NOT_CONFIGURED', 'Local Gemini is not configured.');
  const input = parseGeminiChatRequest(await readJson(request, MAX_GEMINI_BODY_BYTES));
  if (!input.success) return http.fail(400, 'INVALID_REQUEST', input.message);
  const result = await generateLocalReply(
    { content: input.data.content, history: input.data.history, signal: request.signal },
    config,
    limiter,
  );
  const body: GeminiChatResponse = {
    requestId: http.requestId,
    clientRequestId: input.data.clientRequestId,
    mode: 'gemini',
    model: result.model,
    message: { id: `gemini-${input.data.clientRequestId}`, role: 'assistant', content: result.content },
    finishReason: result.finishReason,
  };
  return http.json(body);
}

export async function generateLocalReply(
  input: ChatGenerationInput,
  config: LocalConfig,
  limiter: LocalRequestLimiter,
) {
  const release = limiter.acquire();
  try {
    return await generateGeminiReply(input, config.apiKey, LOCAL_SYSTEM_INSTRUCTIONS_V3);
  } finally {
    release();
  }
}
