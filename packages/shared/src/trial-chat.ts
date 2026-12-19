import type { WORKERS_AI_MODEL } from './chat';
import type { GeminiChatResponse } from './gemini-chat';
import { hasValidChatReply, isRecord } from './validation';

export interface TrialChatResponse extends Omit<GeminiChatResponse, 'mode' | 'model'> {
  mode: 'workers-ai';
  model: typeof WORKERS_AI_MODEL;
}

export function isTrialChatResponse(value: unknown): value is TrialChatResponse {
  return (
    isRecord(value) &&
    value.mode === 'workers-ai' &&
    hasValidChatReply(value) &&
    (value.finishReason === 'stop' || value.finishReason === 'length')
  );
}
