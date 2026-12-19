import type {
  ChatRuntimeResponse,
  DemoChatRequest,
  DemoChatResponse,
  GeminiChatRequest,
  GeminiChatResponse,
} from '@adaptiveai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestChatReply, requestChatRuntime, requestDemoReply } from './chatClient';

const input: DemoChatRequest = { clientRequestId: '00000000-0000-4000-8000-000000000001', content: 'Hello' };
const reply: DemoChatResponse = {
  requestId: '00000000-0000-4000-8000-000000000002',
  clientRequestId: input.clientRequestId,
  mode: 'mock',
  model: 'adaptiveai-mock-v1',
  message: {
    id: `mock-${input.clientRequestId}`,
    role: 'assistant',
    content: 'Hello from the mock provider.',
  },
};
const liveRuntime: ChatRuntimeResponse = { mode: 'gemini', available: true, model: 'gemini-3.5-flash-lite' };
const liveInput: GeminiChatRequest = {
  ...input,
  history: [
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Earlier answer' },
  ],
};
const liveReply: GeminiChatResponse = {
  ...reply,
  mode: 'gemini',
  model: liveRuntime.model,
  finishReason: 'stop',
  message: { ...reply.message, id: `gemini-${input.clientRequestId}` },
};

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('chat HTTP client', () => {
  it('uses the configured Worker origin in a Pages build', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://worker.example.test/');
    const fetchMock = vi.fn().mockResolvedValue(Response.json(liveRuntime));
    vi.stubGlobal('fetch', fetchMock);
    await requestChatRuntime(new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledWith('https://worker.example.test/api/v1/runtime', expect.any(Object));
  });

  it('sends a typed request and accepts a validated reply for that turn', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(reply));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestDemoReply(input, new AbortController().signal)).resolves.toEqual(reply);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/demo/chat',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(input),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('rejects valid-looking replies belonging to another turn', async () => {
    const other = '00000000-0000-4000-8000-000000000099';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ...reply,
          clientRequestId: other,
          message: { ...reply.message, id: `mock-${other}` },
        }),
      ),
    );
    await expect(requestDemoReply(input, new AbortController().signal)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('rejects successful HTML responses instead of treating them as assistant text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>proxy error</html>')));
    await expect(requestDemoReply(input, new AbortController().signal)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it.each(['INTERNAL_ERROR', 'constructor'])(
    'hides the upstream body for unrecognized code %s',
    async (code) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json(
              { error: { code, message: 'private diagnostic', requestId: reply.requestId } },
              { status: 500 },
            ),
          ),
      );
      await expect(requestDemoReply(input, new AbortController().signal)).rejects.toMatchObject({
        code,
        message: 'The response did not complete. Please try again.',
        requestId: reply.requestId,
      });
    },
  );

  it('distinguishes a broken connection from a deliberate cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(requestDemoReply(input, new AbortController().signal)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    const stopped = new AbortController();
    stopped.abort();
    await expect(requestDemoReply(input, stopped.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports a deadline separately from a user cancellation', async () => {
    const deadline = new AbortController();
    deadline.abort();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('Timed out', 'TimeoutError')));
    await expect(requestDemoReply(input, new AbortController().signal)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });
});

describe('runtime discovery and provider routing', () => {
  it.each([
    { mode: 'mock', available: true, model: 'adaptiveai-mock-v1' },
    liveRuntime,
    { ...liveRuntime, available: false },
  ])('validates runtime readiness without generating a message: $mode/$available', async (runtime) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(runtime));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestChatRuntime(new AbortController().signal)).resolves.toEqual(runtime);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/runtime',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...liveRuntime, mode: 'unknown' },
    { ...liveRuntime, available: 'true' },
    { ...liveRuntime, model: '' },
    { ...liveRuntime, mode: 'mock' },
  ])('rejects malformed runtime data', async (runtime) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(runtime)));
    await expect(requestChatRuntime(new AbortController().signal)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('uses the local route with bounded context and a thirty-second client deadline', async () => {
    const deadline = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ...liveReply, finishReason: 'length' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      requestChatReply(liveRuntime, liveInput, new AbortController().signal),
    ).resolves.toMatchObject({ finishReason: 'length' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/local/chat',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(liveInput) }),
    );
    expect(deadline).toHaveBeenCalledWith(30_000);
  });

  it('keeps transient history out of the mock request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(reply));
    vi.stubGlobal('fetch', fetchMock);
    await requestChatReply(
      { mode: 'mock', available: true, model: 'adaptiveai-mock-v1' },
      liveInput,
      new AbortController().signal,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/demo/chat',
      expect.objectContaining({ body: JSON.stringify(input) }),
    );
  });

  it('rejects a mock response to a Gemini request without falling back', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(reply));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      requestChatReply(liveRuntime, liveInput, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects Gemini replies belonging to another turn', async () => {
    const other = '00000000-0000-4000-8000-000000000099';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ...liveReply,
          clientRequestId: other,
          message: { ...liveReply.message, id: `gemini-${other}` },
        }),
      ),
    );
    await expect(
      requestChatReply(liveRuntime, liveInput, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('does not send messages when the runtime is unavailable', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      requestChatReply({ ...liveRuntime, available: false }, liveInput, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a provider failure safely without a mock fallback', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'PROVIDER_AUTH_ERROR',
            message: 'private provider diagnostic',
            requestId: reply.requestId,
          },
        },
        { status: 503 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      requestChatReply(liveRuntime, liveInput, new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'PROVIDER_AUTH_ERROR',
      message: 'Gemini could not connect. Check the server configuration.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
