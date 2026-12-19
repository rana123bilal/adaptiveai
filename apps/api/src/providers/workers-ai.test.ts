import { afterEach, expect, it, vi } from 'vitest';
import { generateWorkersReply } from '../workers-ai';
import { INFERENCE_TIMEOUT_MS, WORKERS_MODEL, type WorkersAI } from './workers-ai';

const input = { content: 'Explain database indexes.', signal: new AbortController().signal };
const answer = { role: 'assistant', content: 'Faster reads.', reasoning_content: 'not part of the response' };
const completion = (finish_reason: string, message: unknown = answer) => ({
  choices: [{ message, finish_reason }],
});
afterEach(() => {
  vi.useRealTimers();
});

it('bounds complete context pairs and returns only final text from the Cloudflare binding', async () => {
  const run = vi.fn<WorkersAI['run']>().mockResolvedValue(completion('length'));
  const recent = [
    { role: 'user', content: 'Using SQL?' },
    { role: 'assistant', content: 'Yes.' },
  ] as const;
  const result = await generateWorkersReply(
    {
      ...input,
      history: [
        { role: 'user', content: 'a'.repeat(3990) },
        { role: 'assistant', content: 'too long' },
        ...recent,
      ],
    },
    { run },
    true,
  );
  expect(run).toHaveBeenCalledExactlyOnceWith(
    WORKERS_MODEL,
    {
      messages: [
        { role: 'system', content: expect.stringMatching(/temporary/) },
        ...recent,
        { role: 'user', content: input.content },
      ],
      reasoning_effort: 'low',
      max_tokens: 768,
      stream: false,
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(result).toEqual({ model: WORKERS_MODEL, content: 'Faster reads.', finishReason: 'length' });
});

it('handles the Workers AI text envelope and never forwards provider metadata', async () => {
  const run = vi
    .fn<WorkersAI['run']>()
    .mockResolvedValue({ response: ' Hello ', usage: { total_tokens: 22 } });
  await expect(generateWorkersReply(input, { run }, false)).resolves.toEqual({
    model: WORKERS_MODEL,
    content: 'Hello',
    finishReason: 'stop',
  });
  expect(JSON.stringify(run.mock.calls[0]?.[1])).toContain('owner conversation');
});

it.each([
  [null, 'PROVIDER_INVALID_RESPONSE'],
  [{ response: '  ' }, 'PROVIDER_EMPTY'],
  [completion('tool_calls'), 'PROVIDER_INVALID_RESPONSE'],
  [completion('content_filter'), 'PROVIDER_BLOCKED'],
  [completion('stop', { role: 'assistant', reasoning_content: 'private' }), 'PROVIDER_INVALID_RESPONSE'],
  [completion('stop', { role: 'user', content: 'forged' }), 'PROVIDER_INVALID_RESPONSE'],
  [{ response: 'a'.repeat(8001) }, 'PROVIDER_INVALID_RESPONSE'],
  [{ response: 'bad\0data' }, 'PROVIDER_INVALID_RESPONSE'],
])('rejects unusable results (%#)', async (value, code) => {
  await expect(generateWorkersReply(input, { run: async () => value }, true)).rejects.toMatchObject({ code });
});

it('sanitizes binding errors and never retries model calls', async () => {
  const run = vi.fn().mockRejectedValue(new Error('private upstream details'));
  await expect(generateWorkersReply(input, { run }, true)).rejects.toMatchObject({
    code: 'PROVIDER_UNAVAILABLE',
    message: 'Live AI is temporarily unavailable.',
  });
  expect(run).toHaveBeenCalledOnce();
});

it('honors cancellation and a hard deadline even if inference does not observe its signal', async () => {
  vi.useFakeTimers();
  const run = vi.fn<WorkersAI['run']>(() => new Promise(() => {}));
  const caller = new AbortController();
  const pending = generateWorkersReply({ ...input, signal: caller.signal }, { run }, true);
  caller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  const timed = expect(generateWorkersReply(input, { run }, true)).rejects.toMatchObject({
    code: 'PROVIDER_TIMEOUT',
  });
  await vi.advanceTimersByTimeAsync(INFERENCE_TIMEOUT_MS);
  await timed;
  expect(run.mock.calls.every(([, , options]) => options?.signal?.aborted)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
