import { describe, expect, it } from 'vitest';
import { isChatRuntimeResponse } from './api';

const guest = { mode: 'mock', model: 'adaptiveai-mock-v1', available: true };
const account = { mode: 'gemini', model: 'gemini-3.5-flash-lite', available: true };

describe('hosted chat discovery', () => {
  it('separates guest and signed-in availability', () => {
    expect(isChatRuntimeResponse({ ...guest, available: false, account })).toBe(true);
    for (const reason of ['region', 'configuration']) {
      expect(isChatRuntimeResponse({ ...guest, account: { ...account, available: false, reason } })).toBe(
        true,
      );
    }
  });

  it('rejects invalid account configuration instead of falling back to guest chat', () => {
    for (const invalid of [
      null,
      {},
      { ...account, available: 'yes' },
      { ...account, model: 'gemini-other' },
      { ...account, reason: 'region' },
      { ...account, available: false, reason: 'unknown' },
      { ...account, apiKey: 'secret' },
      guest,
    ]) {
      expect(isChatRuntimeResponse({ ...guest, account: invalid })).toBe(false);
    }
    expect(isChatRuntimeResponse({ ...account, account })).toBe(false);
  });
});

it('accepts trial access independently of the signed-in provider and rejects malformed switches', () => {
  const workers = { mode: 'workers-ai', model: '@cf/openai/gpt-oss-20b', available: true };
  expect(isChatRuntimeResponse({ ...guest, trial: true, account: workers })).toBe(true);
  expect(isChatRuntimeResponse({ ...guest, trial: false, account })).toBe(true);
  expect(isChatRuntimeResponse({ ...guest, trial: 'yes' })).toBe(false);
  expect(isChatRuntimeResponse({ ...account, trial: true })).toBe(false);
  expect(isChatRuntimeResponse({ ...guest, account: { ...workers, model: account.model } })).toBe(false);
  expect(isChatRuntimeResponse({ ...guest, account: { ...account, model: workers.model } })).toBe(false);
});
