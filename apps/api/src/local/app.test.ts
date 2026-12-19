import {
  type ApiError,
  type HealthResponse,
  isChatRuntimeResponse,
  isGeminiChatResponse,
} from '@adaptiveai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../app';
import { GeminiChatProvider, GeminiProviderError } from '../providers/gemini';
import { createLocalHandler } from './app';
import { LocalRequestLimiter } from './limits';

const env = {
  ALLOWED_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
  LOCAL_GEMINI_ENABLED: 'true',
  GEMINI_API_KEY: 'test-key-never-valid',
};
const input = { clientRequestId: 'b8b3fc83-7368-4fd2-a1a4-e92a466bde08', content: 'Hello', history: [] };
const request = (body: unknown = input, extra: RequestInit = {}, host = 'localhost') =>
  new Request(`http://${host}/api/v1/local/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
    body: JSON.stringify(body),
    ...extra,
  });

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('isolated local HTTP routes', () => {
  it('keeps the production entrypoint mock-only even when live secrets and flags exist', async () => {
    expect((await handleRequest(request(), { ...env, DEMO_ENABLED: 'true' })).status).toBe(404);
    const response = await handleRequest(new Request('http://localhost/api/v1/runtime'), env);
    expect(await response.json()).toEqual({ mode: 'mock', available: false, model: 'adaptiveai-mock-v1' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('only accepts chat preflights for the current entry point', async () => {
    const headers = { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' };
    const preflight = (path: string) =>
      new Request(`http://localhost/api/v1/${path}/chat`, { method: 'OPTIONS', headers });
    const config = { ...env, DEMO_ENABLED: 'true' };
    const responses = [
      await handleRequest(preflight('local'), config),
      await createLocalHandler()(preflight('demo'), config),
    ];
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(response.headers.has('Access-Control-Allow-Methods')).toBe(false);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(headers.Origin);
      expect(((await response.json()) as ApiError).error.code).toBe('NOT_FOUND');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('advertises local configuration without contacting Gemini or exposing secrets', async () => {
    const handler = createLocalHandler();
    const runtime = await handler(new Request('http://localhost/api/v1/runtime'), env);
    const body = await runtime.json();
    expect(body).toEqual({ mode: 'gemini', available: true, model: 'gemini-3.5-flash-lite' });
    expect(isChatRuntimeResponse(body)).toBe(true);
    expect(JSON.stringify(body)).not.toContain(env.GEMINI_API_KEY);
    const health = await handler(new Request('http://localhost/api/v1/health'), env);
    expect(((await health.json()) as HealthResponse).dependencies).toEqual({
      gemini: 'configured',
      supabase: 'not-configured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { GEMINI_API_KEY: '' },
    { GEMINI_API_KEY: ' ' },
    { LOCAL_GEMINI_ENABLED: 'false' },
    { GEMINI_CHAT_MODEL: 'other-model' },
    { GEMINI_API_KEY: 'invalid key with spaces' },
  ])('fails closed with a schema-valid unavailable runtime for invalid config %#', async (override) => {
    const handler = createLocalHandler();
    const config = { ...env, ...override };
    const runtime = await handler(new Request('http://localhost/api/v1/runtime'), config);
    const body = await runtime.json();
    expect(isChatRuntimeResponse(body)).toBe(true);
    expect(body).toMatchObject({ mode: 'gemini', available: false });
    const response = await handler(request(), config);
    expect(response.status).toBe(503);
    expect(((await response.json()) as ApiError).error.code).toBe('GEMINI_NOT_CONFIGURED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['public.example', 'localhost.attacker.example', '0.0.0.0', '192.168.1.10'])(
    'rejects non-loopback request host %s',
    async (host) => {
      const response = await createLocalHandler()(request(input, {}, host), env);
      expect(response.status).toBe(403);
      expect(((await response.json()) as ApiError).error.code).toBe('LOCAL_ONLY');
    },
  );

  it('rejects non-loopback origins even if mistakenly configured and matches local ports exactly', async () => {
    const handler = createLocalHandler();
    const publicOrigin = 'https://public.example';
    const external = await handler(request(input, { headers: { Origin: publicOrigin } }), {
      ...env,
      ALLOWED_ORIGINS: publicOrigin,
    });
    expect(external.status).toBe(403);
    expect(external.headers.has('Access-Control-Allow-Origin')).toBe(false);
    const port = await handler(request(input, { headers: { Origin: 'http://localhost:5174' } }), env);
    expect(port.status).toBe(403);
    expect(((await port.json()) as ApiError).error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('permits only needed preflight headers and supported route methods', async () => {
    const handler = createLocalHandler();
    const headers = {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    };
    const preflight = await handler(
      new Request('http://localhost/api/v1/local/chat', { method: 'OPTIONS', headers }),
      env,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toBe('content-type');
    const denied = await handler(
      new Request('http://localhost/api/v1/local/chat', {
        method: 'OPTIONS',
        headers: { ...headers, 'Access-Control-Request-Headers': 'Authorization' },
      }),
      env,
    );
    expect(denied.status).toBe(400);
    const runtimeHead = await handler(
      new Request('http://localhost/api/v1/runtime', { method: 'HEAD' }),
      env,
    );
    expect(runtimeHead.status).toBe(200);
    expect(await runtimeHead.text()).toBe('');
    const get = await handler(new Request('http://localhost/api/v1/local/chat'), env);
    expect(get.status).toBe(405);
    expect(get.headers.get('Allow')).toBe('POST, OPTIONS');
  });

  it('validates before calling the provider and bounds wire bytes', async () => {
    const handler = createLocalHandler();
    const provider = vi.spyOn(GeminiChatProvider.prototype, 'generate');
    expect((await handler(request({ ...input, model: 'override' }), env)).status).toBe(400);
    const tooLarge = request(input, { body: JSON.stringify(input).padEnd(128 * 1_024 + 1, ' ') });
    expect((await handler(tooLarge, env)).status).toBe(413);
    expect(provider).not.toHaveBeenCalled();
  });

  it('returns only the validated assistant envelope and preserves explicit partial status', async () => {
    vi.spyOn(GeminiChatProvider.prototype, 'generate').mockResolvedValue({
      content: 'A bounded answer.',
      finishReason: 'length',
    });
    const response = await createLocalHandler()(request(), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(isGeminiChatResponse(body)).toBe(true);
    expect(body).toMatchObject({ finishReason: 'length', requestId: response.headers.get('X-Request-Id') });
  });

  it('sanitizes typed provider failures and unexpected exceptions', async () => {
    const handler = createLocalHandler();
    const provider = vi.spyOn(GeminiChatProvider.prototype, 'generate');
    provider.mockRejectedValueOnce(new GeminiProviderError('PROVIDER_BLOCKED'));
    const blocked = await handler(request(), env);
    expect(blocked.status).toBe(422);
    expect(((await blocked.json()) as ApiError).error.code).toBe('PROVIDER_BLOCKED');
    provider.mockRejectedValueOnce(
      Object.assign(new Error('PRIVATE_DETAIL'), { status: 422, code: 'PROVIDER_BLOCKED' }),
    );
    const failed = await handler(request(), env);
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain('PRIVATE_DETAIL');
  });

  it('prioritizes cancellation when the provider fails as the caller disconnects', async () => {
    const controller = new AbortController();
    vi.spyOn(GeminiChatProvider.prototype, 'generate').mockImplementationOnce(async () => {
      controller.abort();
      throw new GeminiProviderError('PROVIDER_UNAVAILABLE');
    });
    const response = await createLocalHandler()(request(input, { signal: controller.signal }), env);
    expect(response.status).toBe(408);
    expect(((await response.json()) as ApiError).error).toMatchObject({
      code: 'REQUEST_CANCELLED',
      requestId: response.headers.get('X-Request-Id'),
    });
  });

  it('rejects concurrent calls and releases the slot after cancellation', async () => {
    const handler = createLocalHandler();
    const controller = new AbortController();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider = vi.spyOn(GeminiChatProvider.prototype, 'generate').mockImplementationOnce(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), {
            once: true,
          });
          started();
        }),
    );
    const first = handler(request(input, { signal: controller.signal }), env);
    await startedPromise;
    const concurrent = await handler(request(), env);
    expect(concurrent.status).toBe(429);
    expect(((await concurrent.json()) as ApiError).error.code).toBe('LOCAL_BUSY');
    controller.abort();
    expect((await first).status).toBe(408);
    provider.mockResolvedValueOnce({ content: 'After cancellation.', finishReason: 'stop' });
    expect((await handler(request(), env)).status).toBe(200);
  });
});

describe('small process-local usage guard', () => {
  it('caps starts per minute and hour, including failed or cancelled attempts', () => {
    const limiter = new LocalRequestLimiter();
    for (let minute = 0; minute < 5; minute += 1) {
      const now = minute * 60_001;
      for (let count = 0; count < 6; count += 1) limiter.acquire(now)();
      expect(() => limiter.acquire(now)).toThrowError(
        expect.objectContaining({ code: 'LOCAL_RATE_LIMITED' }),
      );
    }
    expect(() => limiter.acquire(6 * 60_001)).toThrowError(
      expect.objectContaining({ code: 'LOCAL_RATE_LIMITED' }),
    );
    expect(() => limiter.acquire(3_600_001)()).not.toThrow();
  });
});
