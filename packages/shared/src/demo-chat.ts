import { MAX_MESSAGE_LENGTH } from './chat';
import {
  hasOnlyKeys,
  hasValidChatReply,
  isRecord,
  isUuid,
  parseContent,
  type RequestValidation,
} from './validation';

export const MAX_DEMO_BODY_BYTES = 16 * 1_024;

export type DemoScenario = 'reply' | 'error' | 'slow';

/** Demo requests contain one message and an optional scripted scenario. */
export interface DemoChatRequest {
  clientRequestId: string;
  content: string;
  scenario?: DemoScenario;
}

export interface DemoChatResponse {
  requestId: string;
  clientRequestId: string;
  mode: 'mock';
  model: 'adaptiveai-mock-v1';
  message: { id: string; role: 'assistant'; content: string };
}

export function parseDemoChatRequest(value: unknown): RequestValidation<DemoChatRequest> {
  if (!isRecord(value)) return { success: false, message: 'Send a JSON object.' };
  if (!hasOnlyKeys(value, ['clientRequestId', 'content', 'scenario'])) {
    return { success: false, message: 'The request contains unsupported fields.' };
  }
  if (!isUuid(value.clientRequestId)) {
    return { success: false, message: 'A valid client request ID is required.' };
  }
  if (typeof value.content !== 'string') {
    return { success: false, message: 'Message content must be text.' };
  }
  const content = parseContent(value.content, MAX_MESSAGE_LENGTH);
  if (!content) {
    return { success: false, message: 'Use between 1 and 4,000 characters.' };
  }
  const { scenario } = value;
  if (scenario !== undefined && scenario !== 'reply' && scenario !== 'error' && scenario !== 'slow') {
    return { success: false, message: 'Choose a supported demo scenario.' };
  }
  return {
    success: true,
    data: {
      clientRequestId: value.clientRequestId,
      content,
      ...(scenario === undefined ? {} : { scenario }),
    },
  };
}

export function isDemoChatResponse(value: unknown): value is DemoChatResponse {
  return isRecord(value) && value.mode === 'mock' && hasValidChatReply(value);
}
