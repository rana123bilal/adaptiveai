import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GEMINI_MODEL, GEMINI_DEADLINE_MS, GeminiChatProvider, MAX_UPSTREAM_BYTES } from './gemini';

const testKey = 'test-key-never-valid';
const input = {
  content: 'Hello',
  signal: new AbortController().signal,
  instructions: 'Trusted fixture instructions.',
};
const answer = (parts: unknown[] = [{ text: 'Hello from the fixture.' }], finishReason = 'STOP') => ({
  candidates: [{ content: { role: 'model', parts }, finishReason }],
});
const response = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Gemini transport boundary with mocked fetch only', () => {
  it('uses the fixed endpoint, private header, no redirects, bounded generation and mapped history', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        response(answer([{ thought: true, text: 'PRIVATE_THOUGHT' }, { text: 'Public answer' }])),
      );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new GeminiChatProvider(testKey);
    const result = await provider.generate({
      ...input,
      history: [
        { role: 'user', content: 'Earlier' },
        { role: 'assistant', content: 'Earlier reply' },
      ],
    });
    expect(result).toEqual({ content: 'Public answer', finishReason: 'stop' });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`,
    );
    expect(url).not.toContain(testKey);
    expect(init.redirect).toBe('manual');
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe(testKey);
    const body = JSON.parse(init.body as string) as {
      contents: { role: string }[];
      generationConfig: unknown;
      systemInstruction: unknown;
    };
    expect(body.contents.map((message) => message.role)).toEqual(['user', 'model', 'user']);
    expect(body.generationConfig).toEqual({ maxOutputTokens: 1_024 });
    expect(body.systemInstruction).toEqual({ parts: [{ text: input.instructions }] });
  });

  it('rejects unallowlisted model names before any network call', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(() => new GeminiChatProvider(testKey, '../other')).toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [307, 'PROVIDER_INVALID_RESPONSE'],
    [308, 'PROVIDER_INVALID_RESPONSE'],
    [429, 'PROVIDER_RATE_LIMITED'],
    [401, 'PROVIDER_AUTH_ERROR'],
    [403, 'PROVIDER_AUTH_ERROR'],
    [500, 'PROVIDER_UNAVAILABLE'],
    [503, 'PROVIDER_UNAVAILABLE'],
    [400, 'PROVIDER_INVALID_RESPONSE'],
  ])('sanitizes upstream HTTP %s and never retries or reads its error body', async (status, code) => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetchMock = vi.fn().mockResolvedValue(new Response(body, { status }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new GeminiChatProvider(testKey).generate(input)).rejects.toMatchObject({ code });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    [{ promptFeedback: { blockReason: 'SAFETY' } }, 'PROVIDER_BLOCKED'],
    [
      answer([{ thought: true, text: 'PRIVATE_THOUGHT' }, { text: 'BLOCKED_CONTENT' }], 'SAFETY'),
      'PROVIDER_BLOCKED',
    ],
    [{ candidates: [{ ...answer().candidates[0], safetyRatings: [{ blocked: true }] }] }, 'PROVIDER_BLOCKED'],
    [answer([{ thought: true, text: 'PRIVATE_THOUGHT' }]), 'PROVIDER_EMPTY'],
    [answer([{ text: '' }]), 'PROVIDER_EMPTY'],
    [{ candidates: [] }, 'PROVIDER_EMPTY'],
    [answer([{ functionCall: { name: 'not_enabled' } }]), 'PROVIDER_INVALID_RESPONSE'],
    [answer([{ text: 'x'.repeat(8_001) }]), 'PROVIDER_RESPONSE_TOO_LARGE'],
    [answer([{ text: 'unsupported' }], 'OTHER'), 'PROVIDER_INVALID_RESPONSE'],
    [{ candidates: [answer().candidates[0], answer().candidates[0]] }, 'PROVIDER_INVALID_RESPONSE'],
  ])('rejects blocked, empty or malformed provider data %# without leaking contents', async (body, code) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(body)));
    const result = new GeminiChatProvider(testKey).generate(input);
    await expect(result).rejects.toMatchObject({ code });
    await expect(result).rejects.not.toThrow(/PRIVATE_THOUGHT|BLOCKED_CONTENT/);
  });

  it('marks a bounded partial completion explicitly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response(answer([{ text: 'Partial answer' }], 'MAX_TOKENS'))),
    );
    await expect(new GeminiChatProvider(testKey).generate(input)).resolves.toEqual({
      content: 'Partial answer',
      finishReason: 'length',
    });
  });

  it.each(['malformed', new Uint8Array([0xff])])('rejects malformed JSON or UTF-8 %#', async (body) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } })),
    );
    await expect(new GeminiChatProvider(testKey).generate(input)).rejects.toMatchObject({
      code: 'PROVIDER_INVALID_RESPONSE',
    });
  });

  it('bounds upstream bytes without relying on Content-Length and cancels the stream', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_UPSTREAM_BYTES + 1));
      },
      cancel,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } })),
    );
    await expect(new GeminiChatProvider(testKey).generate(input)).rejects.toMatchObject({
      code: 'PROVIDER_RESPONSE_TOO_LARGE',
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('aborts pending fetch at its server deadline and clears its timer', async () => {
    vi.useFakeTimers();
    let observedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          observedSignal = init.signal as AbortSignal;
          observedSignal.addEventListener(
            'abort',
            () => reject(new DOMException('transport detail', 'AbortError')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = new GeminiChatProvider(testKey).generate(input);
    const assertion = expect(result).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(GEMINI_DEADLINE_MS);
    await assertion;
    expect(observedSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a stalled upstream body on caller abort and removes the deadline timer', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } })),
    );
    const result = new GeminiChatProvider(testKey).generate({ ...input, signal: controller.signal });
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await assertion;
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not call fetch when already cancelled and sanitizes transport failures', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('PRIVATE_TRANSPORT_DETAIL'));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();
    await expect(
      new GeminiChatProvider(testKey).generate({ ...input, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(new GeminiChatProvider(testKey).generate(input)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
  });
});
