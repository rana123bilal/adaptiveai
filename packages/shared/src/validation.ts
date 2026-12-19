import { MAX_RESPONSE_LENGTH, WORKERS_AI_MODEL } from './chat';

export type RequestValidation<T> = { success: true; data: T } | { success: false; message: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function parseContent(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return;
  const content = value.trim();
  return content && content.length <= limit ? content : undefined;
}

export function hasValidChatModel({ mode, model }: Record<string, unknown>): boolean {
  return (
    (mode === 'mock' && model === 'adaptiveai-mock-v1') ||
    (mode === 'gemini' && typeof model === 'string' && /^gemini-[a-z0-9.-]{1,80}$/.test(model))
  );
}

/** Reply IDs derive from the client request ID. The size limit includes surrounding whitespace. */
export function hasValidChatReply(value: Record<string, unknown>): boolean {
  const { requestId, clientRequestId, message } = value;
  return (
    (hasValidChatModel(value) || (value.mode === 'workers-ai' && value.model === WORKERS_AI_MODEL)) &&
    isUuid(requestId) &&
    isUuid(clientRequestId) &&
    isRecord(message) &&
    message.id === `${value.mode}-${clientRequestId}` &&
    message.role === 'assistant' &&
    typeof message.content === 'string' &&
    message.content.length <= MAX_RESPONSE_LENGTH &&
    message.content.trim().length > 0
  );
}
