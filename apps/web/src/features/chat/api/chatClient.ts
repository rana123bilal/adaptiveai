import {
  API_PREFIX,
  type ChatRuntimeResponse,
  type DemoChatRequest,
  type DemoChatResponse,
  type GeminiChatRequest,
  type GeminiChatResponse,
  isChatRuntimeResponse,
  isDemoChatResponse,
  isGeminiChatResponse,
} from '@adaptiveai/shared';

export class ChatRequestError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ChatRequestError';
  }
}

const errorMessages: Record<string, string> = {
  DEMO_FAILURE: 'The demo response failed. Please try again.',
  DEMO_DISABLED: 'The demo is disabled on this server.',
  BODY_TOO_LARGE: 'This message is too large. Shorten it and start a new message.',
  INVALID_REQUEST: 'The server could not accept this message. Please start a new message.',
  RATE_LIMITED: 'Too many requests. Give it a moment, then try again.',
  LOCAL_ONLY: 'Gemini chat is available only on the local development server.',
  GEMINI_NOT_CONFIGURED: 'Gemini is unavailable. Check the server configuration.',
  LOCAL_RATE_LIMITED: 'The local request limit was reached. Wait a moment, then try again.',
  LOCAL_BUSY: 'The local chat server is busy. Please try again shortly.',
  PROVIDER_RATE_LIMITED: 'Gemini has reached its request limit. Please try again later.',
  PROVIDER_AUTH_ERROR: 'Gemini could not connect. Check the server configuration.',
  PROVIDER_UNAVAILABLE: 'Gemini is temporarily unavailable. Please try again later.',
  PROVIDER_TIMEOUT: 'Gemini took too long to respond. You can try again.',
  PROVIDER_BLOCKED: 'Gemini could not answer this message. Please try a different prompt.',
  PROVIDER_EMPTY: 'Gemini returned no text. Please try again.',
  PROVIDER_INVALID_RESPONSE: 'Gemini returned an unexpected response. Please try again.',
  PROVIDER_RESPONSE_TOO_LARGE: 'Gemini returned too much text. Try asking for a shorter answer.',
};

async function requestJson(
  path: string,
  options: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = AbortSignal.any([signal, timeout]);
  const base = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
  try {
    const response = await fetch(`${base}${API_PREFIX}${path}`, {
      ...options,
      signal: combined,
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      let code = 'REQUEST_FAILED';
      let requestId: string | undefined;
      if (
        body &&
        typeof body === 'object' &&
        'error' in body &&
        body.error &&
        typeof body.error === 'object'
      ) {
        if ('code' in body.error && typeof body.error.code === 'string') code = body.error.code;
        if ('requestId' in body.error && typeof body.error.requestId === 'string')
          requestId = body.error.requestId;
      }
      const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : undefined;
      throw new ChatRequestError(
        message ?? 'The response did not complete. Please try again.',
        code,
        requestId,
      );
    }
    return body;
  } catch (error) {
    if (signal.aborted) throw new DOMException('Response stopped.', 'AbortError');
    if (timeout.aborted)
      throw new ChatRequestError('The response took too long. You can try again.', 'TIMEOUT');
    if (error instanceof ChatRequestError) throw error;
    throw new ChatRequestError(
      'Could not reach the chat server. Check your connection and try again.',
      'NETWORK_ERROR',
    );
  }
}

function invalidResponse(): ChatRequestError {
  return new ChatRequestError(
    'The server returned an unexpected response. Please try again.',
    'INVALID_RESPONSE',
  );
}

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
  runtime: ChatRuntimeResponse,
  input: GeminiChatRequest,
  signal: AbortSignal,
): Promise<DemoChatResponse | GeminiChatResponse> {
  if (!runtime.available)
    throw new ChatRequestError('The chat server is unavailable. Retry the connection.', 'UNAVAILABLE');
  if (runtime.mode === 'mock') {
    return requestDemoReply({ clientRequestId: input.clientRequestId, content: input.content }, signal);
  }
  const body = await requestJson(
    '/local/chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
    },
    signal,
    30_000,
  );
  if (!isGeminiChatResponse(body) || body.clientRequestId !== input.clientRequestId) throw invalidResponse();
  return body;
}
