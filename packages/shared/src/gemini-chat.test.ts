import { describe, expect, it } from 'vitest';
import { isChatRuntimeResponse } from './api';
import { isGeminiChatResponse, parseGeminiChatRequest } from './gemini-chat';

const id = 'b8b3fc83-7368-4fd2-a1a4-e92a466bde08';
const input = { clientRequestId: id, content: 'Hello', history: [] };
const pair = [
  { role: 'user', content: 'Hello' },
  { role: 'assistant', content: 'Welcome.' },
];
const reply = {
  requestId: '00000000-0000-4000-8000-000000000002',
  clientRequestId: id,
  mode: 'gemini',
  model: 'gemini-3.5-flash-lite',
  message: { id: `gemini-${id}`, role: 'assistant', content: 'Hello.' },
  finishReason: 'stop',
};

describe('bounded local Gemini contracts', () => {
  it('normalizes a complete context pair and preserves only allowed fields', () => {
    const history = pair.map(({ role, content }) => ({ role, content: `  ${content}\n` }));
    expect(parseGeminiChatRequest({ ...input, content: '  Continue  ', history })).toEqual({
      success: true,
      data: { ...input, content: 'Continue', history: pair },
    });
  });

  it.each([
    { ...input, model: 'untrusted' },
    { ...input, system: 'override' },
    { ...input, instructions: 'override' },
    { ...input, user_id: id },
    { ...input, content: 'a'.repeat(4_001) },
    { ...input, content: ' ' },
    { ...input, clientRequestId: 'x' },
    { ...input, history: undefined },
    { ...input, history: [pair[0]] },
    { ...input, history: [...pair].reverse() },
    { ...input, history: [{ role: 'system', content: 'x' }, pair[1]] },
    { ...input, history: [{ ...pair[0], model: 'override' }, pair[1]] },
    { ...input, history: [pair[0], { role: 'assistant', content: ' \n ' }] },
    { ...input, history: [{ role: 'user', content: 1 }, pair[1]] },
    { ...input, history: [pair[0], { role: 'assistant', content: 'a'.repeat(8_001) }] },
    { ...input, history: [{ role: 'user', content: 'a'.repeat(4_001) }, pair[1]] },
    { ...input, history: Array.from({ length: 7 }).flatMap(() => pair) },
  ])('rejects privileged or malformed context %#', (value) => {
    expect(parseGeminiChatRequest(value).success).toBe(false);
  });

  it('enforces the aggregate context limit independently of per-message limits', () => {
    const history = Array.from({ length: 2 }).flatMap(() => [
      { role: 'user', content: 'u'.repeat(4_000) },
      { role: 'assistant', content: 'a'.repeat(8_000) },
    ]);
    expect(parseGeminiChatRequest({ ...input, history }).success).toBe(true);
    expect(parseGeminiChatRequest({ ...input, history: [...history, ...pair] }).success).toBe(false);
  });

  it('checks response identities, output bounds, model and terminal reason', () => {
    expect(isGeminiChatResponse(reply)).toBe(true);
    expect(isGeminiChatResponse({ ...reply, finishReason: 'length' })).toBe(true);
    expect(isGeminiChatResponse({ ...reply, mode: 'mock' })).toBe(false);
    expect(isGeminiChatResponse({ ...reply, finishReason: 'SAFETY' })).toBe(false);
    expect(isGeminiChatResponse({ ...reply, model: 'https://other.example' })).toBe(false);
    const wrongId = { ...reply.message, id: `gemini-${reply.requestId}` };
    expect(isGeminiChatResponse({ ...reply, message: wrongId })).toBe(false);
    const content = 'x'.repeat(8_000);
    expect(isGeminiChatResponse({ ...reply, message: { ...reply.message, content } })).toBe(true);
    expect(isGeminiChatResponse({ ...reply, message: { ...reply.message, content: `${content} ` } })).toBe(
      false,
    );
  });

  it('applies the same Gemini model bounds to runtime discovery and replies', () => {
    const runtime = { mode: 'gemini', available: true };
    const longest = `gemini-${'a'.repeat(80)}`;
    expect(isChatRuntimeResponse({ ...runtime, model: longest })).toBe(true);
    expect(isGeminiChatResponse({ ...reply, model: longest })).toBe(true);
    for (const model of ['gemini-', `${longest}a`, 'gemini-test/invalid', ['gemini-test']]) {
      expect(isChatRuntimeResponse({ ...runtime, model })).toBe(false);
      expect(isGeminiChatResponse({ ...reply, model })).toBe(false);
    }
  });

  it('distinguishes mock and Gemini configuration readiness', () => {
    expect(isChatRuntimeResponse({ mode: 'mock', available: true, model: 'adaptiveai-mock-v1' })).toBe(true);
    expect(isChatRuntimeResponse({ mode: 'gemini', available: false, model: 'gemini-3.5-flash-lite' })).toBe(
      true,
    );
    expect(isChatRuntimeResponse({ mode: 'gemini', available: 'true', model: 'gemini-3.5-flash-lite' })).toBe(
      false,
    );
    expect(isChatRuntimeResponse({ mode: 'mock', available: true, model: 'gemini-3.5-flash-lite' })).toBe(
      false,
    );
  });
});
