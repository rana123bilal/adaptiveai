import { MAX_RESPONSE_LENGTH } from '@adaptiveai/shared';
import { type ChatGenerationInput, type ChatProvider, cancellationError } from './provider';

export const GEMINI_DEADLINE_MS = 20_000;
export const MAX_UPSTREAM_BYTES = 64 * 1_024;
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const failures = {
  PROVIDER_RATE_LIMITED: [429, 'Gemini has reached its request limit. Try again later.'],
  PROVIDER_AUTH_ERROR: [503, 'Gemini could not authenticate this configuration.'],
  PROVIDER_UNAVAILABLE: [503, 'Gemini is temporarily unavailable. Please try again later.'],
  PROVIDER_TIMEOUT: [504, 'Gemini took too long to respond.'],
  PROVIDER_BLOCKED: [422, 'Gemini could not answer this request. Try rephrasing it.'],
  PROVIDER_EMPTY: [502, 'Gemini returned no answer. Please try again.'],
  PROVIDER_INVALID_RESPONSE: [502, 'Gemini returned an unsupported response.'],
  PROVIDER_RESPONSE_TOO_LARGE: [502, 'Gemini returned a response beyond the response size limit.'],
} as const;

export class GeminiProviderError extends Error {
  readonly status: number;
  constructor(readonly code: keyof typeof failures) {
    super(failures[code][1]);
    this.name = 'GeminiProviderError';
    this.status = failures[code][0];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Shared by explicit Gemini entry points. The default Worker never imports this adapter. */
export class GeminiChatProvider implements ChatProvider {
  readonly model: string;

  constructor(
    private readonly apiKey: string,
    model = DEFAULT_GEMINI_MODEL,
  ) {
    if (model !== DEFAULT_GEMINI_MODEL) throw new GeminiProviderError('PROVIDER_AUTH_ERROR');
    this.model = model;
  }

  async generate({
    content,
    history = [],
    signal,
    instructions,
  }: ChatGenerationInput): Promise<{ content: string; finishReason: 'stop' | 'length' }> {
    if (signal.aborted) throw cancellationError();
    if (!instructions?.trim()) throw new GeminiProviderError('PROVIDER_INVALID_RESPONSE');
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, GEMINI_DEADLINE_MS);
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
        {
          method: 'POST',
          // This Worker's compatibility date rejects 'error'. Handle 3xx below without forwarding the key.
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: instructions }] },
            contents: [
              ...history.map((message) => ({
                role: message.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: message.content }],
              })),
              { role: 'user', parts: [{ text: content }] },
            ],
            generationConfig: { maxOutputTokens: 1_024 },
          }),
        },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 429) throw new GeminiProviderError('PROVIDER_RATE_LIMITED');
        if (response.status === 401 || response.status === 403)
          throw new GeminiProviderError('PROVIDER_AUTH_ERROR');
        if (response.status >= 500) throw new GeminiProviderError('PROVIDER_UNAVAILABLE');
        throw new GeminiProviderError('PROVIDER_INVALID_RESPONSE');
      }
      const body = await readUpstreamJson(response, controller.signal);
      if (controller.signal.aborted) throw cancellationError();
      return parseAnswer(body);
    } catch (error) {
      if (signal.aborted) throw cancellationError();
      if (timedOut) throw new GeminiProviderError('PROVIDER_TIMEOUT');
      if (error instanceof GeminiProviderError) throw error;
      throw new GeminiProviderError('PROVIDER_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

async function readUpstreamJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const type = (response.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json' || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    throw new GeminiProviderError('PROVIDER_INVALID_RESPONSE');
  }
  if (Number(response.headers.get('Content-Length')) > MAX_UPSTREAM_BYTES) {
    void response.body.cancel().catch(() => undefined);
    throw new GeminiProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  }
  if (signal.aborted) {
    void response.body.cancel().catch(() => undefined);
    throw cancellationError();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (signal.aborted) throw cancellationError();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_UPSTREAM_BYTES) throw new GeminiProviderError('PROVIDER_RESPONSE_TOO_LARGE');
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (signal.aborted || error instanceof GeminiProviderError) throw error;
    throw new GeminiProviderError('PROVIDER_INVALID_RESPONSE');
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

function parseAnswer(value: unknown): { content: string; finishReason: 'stop' | 'length' } {
  const invalid = () => new GeminiProviderError('PROVIDER_INVALID_RESPONSE');
  if (!isRecord(value)) throw invalid();
  if (value.promptFeedback !== undefined) {
    if (!isRecord(value.promptFeedback)) throw invalid();
    const reason = value.promptFeedback.blockReason;
    if (reason !== undefined && typeof reason !== 'string') throw invalid();
    if (reason && reason !== 'BLOCK_REASON_UNSPECIFIED') throw new GeminiProviderError('PROVIDER_BLOCKED');
    rejectBlockedRatings(value.promptFeedback.safetyRatings);
  }
  if (!Array.isArray(value.candidates)) throw invalid();
  if (value.candidates.length === 0) throw new GeminiProviderError('PROVIDER_EMPTY');
  if (value.candidates.length !== 1 || !isRecord(value.candidates[0])) throw invalid();
  const candidate = value.candidates[0];
  rejectBlockedRatings(candidate.safetyRatings);
  const reason = candidate.finishReason;
  if (
    ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY'].includes(
      String(reason),
    )
  ) {
    throw new GeminiProviderError('PROVIDER_BLOCKED');
  }
  if (reason !== 'STOP' && reason !== 'MAX_TOKENS') throw invalid();
  if (
    !isRecord(candidate.content) ||
    candidate.content.role !== 'model' ||
    !Array.isArray(candidate.content.parts)
  ) {
    throw new GeminiProviderError('PROVIDER_EMPTY');
  }
  let content = '';
  for (const part of candidate.content.parts) {
    if (!isRecord(part) || (part.thought !== undefined && typeof part.thought !== 'boolean')) throw invalid();
    if (part.thought === true) continue;
    if (
      typeof part.text !== 'string' ||
      Object.keys(part).some((key) => !['text', 'thought', 'thoughtSignature'].includes(key))
    )
      throw invalid();
    content += part.text;
    if (content.length > MAX_RESPONSE_LENGTH) throw new GeminiProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  }
  if (!content.trim()) throw new GeminiProviderError('PROVIDER_EMPTY');
  return { content: content.trim(), finishReason: reason === 'MAX_TOKENS' ? 'length' : 'stop' };
}

function rejectBlockedRatings(ratings: unknown): void {
  if (ratings === undefined) return;
  if (
    !Array.isArray(ratings) ||
    ratings.some(
      (rating) => !isRecord(rating) || (rating.blocked !== undefined && typeof rating.blocked !== 'boolean'),
    )
  ) {
    throw new GeminiProviderError('PROVIDER_INVALID_RESPONSE');
  }
  if (ratings.some((rating: Record<string, unknown>) => rating.blocked === true)) {
    throw new GeminiProviderError('PROVIDER_BLOCKED');
  }
}
