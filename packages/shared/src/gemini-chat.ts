import {
  MAX_HISTORY_CHARACTERS, MAX_HISTORY_MESSAGES, MAX_MESSAGE_LENGTH, MAX_RESPONSE_LENGTH,
  type ChatContextMessage,
} from './chat';
import { isRecord, UUID_PATTERN } from './validation';

export const MAX_GEMINI_BODY_BYTES = 128 * 1_024;

export interface GeminiChatRequest {
  clientRequestId: string;
  content: string;
  history: ChatContextMessage[];
}

export interface GeminiChatResponse {
  requestId: string;
  clientRequestId: string;
  mode: 'gemini';
  model: string;
  message: { id: string; role: 'assistant'; content: string };
  finishReason: 'stop' | 'length';
}

type RequestValidation =
  | { success: true; data: GeminiChatRequest }
  | { success: false; message: string };

export function parseGeminiChatRequest(value: unknown): RequestValidation {
  if (!isRecord(value)) return { success: false, message: 'Send a JSON object.' };
  if (Object.keys(value).some((key) => !['clientRequestId', 'content', 'history'].includes(key))) {
    return { success: false, message: 'The request contains unsupported fields.' };
  }
  if (typeof value.clientRequestId !== 'string' || !UUID_PATTERN.test(value.clientRequestId)) {
    return { success: false, message: 'A valid client request ID is required.' };
  }
  if (typeof value.content !== 'string' || !value.content.trim() || value.content.trim().length > MAX_MESSAGE_LENGTH) {
    return { success: false, message: 'Use between 1 and 4,000 characters.' };
  }
  if (!Array.isArray(value.history) || value.history.length > MAX_HISTORY_MESSAGES || value.history.length % 2 !== 0) {
    return { success: false, message: 'History must contain at most 12 messages in complete user/assistant pairs.' };
  }
  const history: ChatContextMessage[] = [];
  let characters = 0;
  for (const [index, message] of value.history.entries()) {
    const role = index % 2 === 0 ? 'user' : 'assistant';
    const limit = role === 'user' ? MAX_MESSAGE_LENGTH : MAX_RESPONSE_LENGTH;
    if (!isRecord(message) || Object.keys(message).some((key) => !['role', 'content'].includes(key))
      || message.role !== role || typeof message.content !== 'string'
      || !message.content.trim() || message.content.trim().length > limit) {
      return { success: false, message: 'History contains an invalid message or role order.' };
    }
    const content = message.content.trim();
    characters += content.length;
    if (characters > MAX_HISTORY_CHARACTERS) {
      return { success: false, message: 'History must not exceed 24,000 characters.' };
    }
    history.push({ role, content });
  }
  return { success: true, data: { clientRequestId: value.clientRequestId, content: value.content.trim(), history } };
}

export function isGeminiChatResponse(value: unknown): value is GeminiChatResponse {
  return isRecord(value) && isRecord(value.message)
    && typeof value.requestId === 'string' && UUID_PATTERN.test(value.requestId)
    && typeof value.clientRequestId === 'string' && UUID_PATTERN.test(value.clientRequestId)
    && value.mode === 'gemini'
    && typeof value.model === 'string' && /^gemini-[a-z0-9.-]{1,80}$/.test(value.model)
    && value.message.id === `gemini-${value.clientRequestId}`
    && value.message.role === 'assistant'
    && typeof value.message.content === 'string' && value.message.content.trim().length > 0
    && value.message.content.length <= MAX_RESPONSE_LENGTH
    && (value.finishReason === 'stop' || value.finishReason === 'length');
}
