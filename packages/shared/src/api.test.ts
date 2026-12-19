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
