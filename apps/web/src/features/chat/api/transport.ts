import { API_PREFIX } from '@adaptiveai/shared';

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
  CHAT_UNAVAILABLE: 'Chat is unavailable. Check your connection and try again.',
  AUTH_REQUIRED: 'Your session expired. Sign in again.',
  AUTH_UNAVAILABLE: 'Could not verify your account. Try again.',
  HISTORY_UNAVAILABLE: 'Could not reach your saved chats. Please try again.',
  HISTORY_CONFLICT: 'This conversation changed in another tab. Reload to see the latest messages.',
  NOT_FOUND: 'This conversation is no longer available.',
  DEMO_FAILURE: 'The demo response failed. Please try again.',
  DEMO_DISABLED: 'The demo is disabled on this server.',
  BODY_TOO_LARGE: 'This message is too large. Shorten it and start a new message.',
  INVALID_REQUEST: 'The server could not accept this message. Please start a new message.',
  RATE_LIMITED: 'Too many requests. Give it a moment, then try again.',
  LOCAL_ONLY: 'Gemini chat is available only on the local development server.',
  GEMINI_NOT_CONFIGURED: 'Gemini is unavailable. Check the server configuration.',
  GEMINI_CONSENT_REQUIRED: 'Review the Gemini disclosure before sending. If it’s missing, reload the page.',
  WORKERS_AI_CONSENT_REQUIRED:
    'Review the Cloudflare Workers AI disclosure before sending. If it’s missing, reload the page.',
  TRIAL_UNAVAILABLE: 'Live AI is unavailable right now. You can still try the scripted Demo.',
  REGION_UNAVAILABLE: 'Gemini is unavailable in your region.',
  USER_DAILY_LIMIT: 'You’ve reached your daily limit of 5 Gemini sends. Try again tomorrow.',
  PROJECT_DAILY_LIMIT: 'This app has reached its daily Gemini limit. Try again tomorrow.',
  PROJECT_BUSY: 'Gemini is busy with other requests. Try again in a moment.',
  GENERATION_ALREADY_ATTEMPTED:
    'Gemini already attempted this request. Failed attempts count toward your daily limit.',
  EMAIL_UNVERIFIED: 'Verify your email address and sign in again to use Gemini.',
  QUOTA_UNAVAILABLE: 'We couldn’t check the Gemini usage limit. Try again later.',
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

export type ChatTransport = (path: string, options: RequestInit) => Promise<Response>;

const guestRequest: ChatTransport = (path, options) => {
  const base = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
  return fetch(`${base}${API_PREFIX}${path}`, options);
};

export async function requestJson(
  path: string,
  options: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
  request: ChatTransport = guestRequest,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = AbortSignal.any([signal, timeout]);
  try {
    const response = await request(path, {
      ...options,
      signal: combined,
    });
    if (response.status === 204) return undefined;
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

export function invalidResponse(): ChatRequestError {
  return new ChatRequestError(
    'The server returned an unexpected response. Please try again.',
    'INVALID_RESPONSE',
  );
}
