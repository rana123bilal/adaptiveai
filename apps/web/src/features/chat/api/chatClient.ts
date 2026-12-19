import {
  type ChatRuntimeResponse,
  type DemoChatRequest,
  type DemoChatResponse,
  type GeminiChatRequest,
  type GeminiChatResponse,
  isChatRuntimeResponse,
  isDemoChatResponse,
  isGeminiChatResponse,
  isTrialChatResponse,
  type TrialChatResponse,
} from '@adaptiveai/shared';

import { ChatRequestError, invalidResponse, requestJson } from './transport';

export { ChatRequestError } from './transport';

export async function requestChatRuntime(signal: AbortSignal): Promise<ChatRuntimeResponse> {
  const body = await requestJson(
    '/runtime',
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    },
    signal,
    10_000,
  );
  if (!isChatRuntimeResponse(body)) throw invalidResponse();
  return body;
}

export async function requestDemoReply(
  input: DemoChatRequest,
  signal: AbortSignal,
): Promise<DemoChatResponse> {
  const body = await requestJson(
    '/demo/chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
    },
    signal,
    12_000,
  );
  if (!isDemoChatResponse(body) || body.clientRequestId !== input.clientRequestId) throw invalidResponse();
  return body;
}

export async function requestChatReply(
  runtime: Pick<ChatRuntimeResponse, 'available' | 'model'> & {
    mode: ChatRuntimeResponse['mode'] | 'workers-ai';
  },
  input: GeminiChatRequest,
  signal: AbortSignal,
): Promise<DemoChatResponse | GeminiChatResponse | TrialChatResponse> {
  if (!runtime.available)
    throw new ChatRequestError('The chat server is unavailable. Retry the connection.', 'UNAVAILABLE');
  if (runtime.mode === 'mock') {
    return requestDemoReply({ clientRequestId: input.clientRequestId, content: input.content }, signal);
  }
  const trial = runtime.mode === 'workers-ai';
  const body = await requestJson(
    trial ? '/trial/chat' : '/local/chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
    },
    signal,
    30_000,
  );
  if (trial) {
    if (!isTrialChatResponse(body) || body.clientRequestId !== input.clientRequestId) throw invalidResponse();
    return body;
  }
  if (!isGeminiChatResponse(body) || body.clientRequestId !== input.clientRequestId) throw invalidResponse();
  return body;
}
