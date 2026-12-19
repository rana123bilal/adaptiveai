import { expect, it } from 'vitest';
import { isTrialChatResponse, type TrialChatResponse } from './trial-chat';

const clientRequestId = 'c0d8081d-02d2-48c4-acc4-91bb58a68ff6';
const reply: TrialChatResponse = {
  requestId: '4bf77a82-e83a-434e-8ee8-a6adebc4eddb',
  clientRequestId,
  mode: 'workers-ai',
  model: '@cf/openai/gpt-oss-20b',
  finishReason: 'stop',
  message: { id: `workers-ai-${clientRequestId}`, content: 'Hello', role: 'assistant' },
};

it('accepts only validated Workers AI answers bound to the correct request', () => {
  expect(isTrialChatResponse(reply)).toBe(true);
  expect(isTrialChatResponse({ ...reply, finishReason: 'length' })).toBe(true);
  for (const invalid of [
    { mode: 'mock' },
    { model: '@cf/other/model' },
    { finishReason: 'unknown' },
    { requestId: 'invalid' },
    { message: { ...reply.message, id: `gemini-${clientRequestId}` } },
    { message: { ...reply.message, content: ' ' } },
    { message: { ...reply.message, role: 'user' } },
    { message: { ...reply.message, content: 'a'.repeat(8001) } },
  ]) {
    expect(isTrialChatResponse({ ...reply, ...invalid })).toBe(false);
  }
});
