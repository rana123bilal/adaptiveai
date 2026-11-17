import { describe, expect, it } from 'vitest';
import { isChatRuntimeResponse } from './api';
import { isGeminiChatResponse, parseGeminiChatRequest } from './gemini-chat';

const id = 'b8b3fc83-7368-4fd2-a1a4-e92a466bde08';
const input = { clientRequestId: id, content: 'Hello', history: [] };
const pair = [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Welcome.' }];

describe('bounded local Gemini contracts', () => {
  it('normalizes a complete context pair and preserves only allowed fields', () => {
    expect(parseGeminiChatRequest({ ...input, content: '  Continue  ', history: pair })).toEqual({
      success: true, data: { ...input, content: 'Continue', history: pair },
    });
  });

  it.each([
    { ...input, model: 'untrusted' }, { ...input, system: 'override' }, { ...input, instructions: 'override' }, { ...input, user_id: id },
    { ...input, content: 'a'.repeat(4_001) }, { ...input, content: ' ' }, { ...input, clientRequestId: 'x' },
    { ...input, history: undefined }, { ...input, history: [pair[0]] },
    { ...input, history: [...pair].reverse() },
    { ...input, history: [{ role: 'system', content: 'x' }, pair[1]] },
    { ...input, history: [{ ...pair[0], model: 'override' }, pair[1]] },
    { ...input, history: [pair[0], { role: 'assistant', content: 'a'.repeat(8_001) }] },
    { ...input, history: [{ role: 'user', content: 'a'.repeat(4_001) }, pair[1]] },
    { ...input, history: Array.from({ length: 7 }).flatMap(() => pair) },
  ])('rejects privileged or malformed context %#', (value) => {
    expect(parseGeminiChatRequest(value).success).toBe(false);
  });

  it('enforces the aggregate context limit independently of per-message limits', () => {
    const history = Array.from({ length: 2 }).flatMap(() => [
      { role: 'user', content: 'u'.repeat(4_000) }, { role: 'assistant', content: 'a'.repeat(8_000) },
    ]);
    expect(parseGeminiChatRequest({ ...input, history }).success).toBe(true);
    expect(parseGeminiChatRequest({ ...input, history: [...history, ...pair] }).success).toBe(false);
  });

  it('checks response identities, output bounds, model and terminal reason', () => {
    const valid = {
      requestId: id, clientRequestId: id, mode: 'gemini', model: 'gemini-3.5-flash-lite',
      message: { id: `gemini-${id}`, role: 'assistant', content: 'Hello.' }, finishReason: 'stop',
    };
    expect(isGeminiChatResponse(valid)).toBe(true);
    expect(isGeminiChatResponse({ ...valid, finishReason: 'length' })).toBe(true);
    expect(isGeminiChatResponse({ ...valid, mode: 'mock' })).toBe(false);
    expect(isGeminiChatResponse({ ...valid, finishReason: 'SAFETY' })).toBe(false);
    expect(isGeminiChatResponse({ ...valid, model: 'https://other.example' })).toBe(false);
    expect(isGeminiChatResponse({ ...valid, message: { ...valid.message, id: 'gemini-65f13bb0-304c-4d61-9dba-7aa38ebf7583' } })).toBe(false);
    expect(isGeminiChatResponse({ ...valid, message: { ...valid.message, content: 'x'.repeat(8_001) } })).toBe(false);
  });

  it('distinguishes mock and Gemini configuration readiness', () => {
    expect(isChatRuntimeResponse({ mode: 'mock', available: true, model: 'adaptiveai-mock-v1' })).toBe(true);
    expect(isChatRuntimeResponse({ mode: 'gemini', available: false, model: 'gemini-3.5-flash-lite' })).toBe(true);
    expect(isChatRuntimeResponse({ mode: 'gemini', available: 'true', model: 'gemini-3.5-flash-lite' })).toBe(false);
    expect(isChatRuntimeResponse({ mode: 'mock', available: true, model: 'gemini-3.5-flash-lite' })).toBe(false);
  });
});
