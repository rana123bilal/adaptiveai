import {
  type ChatContextMessage,
  MAX_HISTORY_CHARACTERS,
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_LENGTH,
  MAX_RESPONSE_LENGTH,
} from './chat';
import {
  hasOnlyKeys,
  hasValidChatReply,
  isRecord,
  isUuid,
  parseContent,
  type RequestValidation,
} from './validation';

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

function parseHistoryMessage(
  value: unknown,
  role: ChatContextMessage['role'],
): ChatContextMessage | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ['role', 'content']) || value.role !== role) return;
  const limit = role === 'user' ? MAX_MESSAGE_LENGTH : MAX_RESPONSE_LENGTH;
  const content = parseContent(value.content, limit);
  return content ? { role, content } : undefined;
}

export function parseGeminiChatRequest(value: unknown): RequestValidation<GeminiChatRequest> {
  if (!isRecord(value)) return { success: false, message: 'Send a JSON object.' };
  if (!hasOnlyKeys(value, ['clientRequestId', 'content', 'history'])) {
    return { success: false, message: 'The request contains unsupported fields.' };
  }
  if (!isUuid(value.clientRequestId)) {
    return { success: false, message: 'A valid client request ID is required.' };
  }
  const content = parseContent(value.content, MAX_MESSAGE_LENGTH);
  if (!content) {
    return { success: false, message: 'Use between 1 and 4,000 characters.' };
  }
  if (
    !Array.isArray(value.history) ||
    value.history.length > MAX_HISTORY_MESSAGES ||
    value.history.length % 2 !== 0
  ) {
    return {
      success: false,
      message: 'History must contain at most 12 messages in complete user/assistant pairs.',
    };
  }
  const history: ChatContextMessage[] = [];
  let characters = 0;
  for (const [index, item] of value.history.entries()) {
    const message = parseHistoryMessage(item, index % 2 === 0 ? 'user' : 'assistant');
    if (!message) {
      return { success: false, message: 'History contains an invalid message or role order.' };
    }
    characters += message.content.length;
    if (characters > MAX_HISTORY_CHARACTERS) {
      return { success: false, message: 'History must not exceed 24,000 characters.' };
    }
    history.push(message);
  }
  return { success: true, data: { clientRequestId: value.clientRequestId, content, history } };
}

export function isGeminiChatResponse(value: unknown): value is GeminiChatResponse {
  return (
    isRecord(value) &&
    value.mode === 'gemini' &&
    hasValidChatReply(value) &&
    (value.finishReason === 'stop' || value.finishReason === 'length')
  );
}
