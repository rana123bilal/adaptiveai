import { describe, expect, it } from 'vitest';
import { isMeResponse, readSupabaseConfig } from './index';

const user = { id: '32cf5bc2-c9e8-486c-a217-67f5ab359c93', email: 'person+demo@example.org' };
const url = 'https://testproject.supabase.co';
const key = 'sb_publishable_test_key';

describe('hosted Supabase configuration', () => {
  it('accepts a project origin with an optional trailing slash', () => {
    for (const origin of [url, `${url}/`]) {
      expect(readSupabaseConfig(origin, key)).toEqual({ url, publishableKey: key });
    }
  });

  it.each([
    undefined,
    '',
    'http://testproject.supabase.co',
    'https://supabase.co',
    'https://extra.testproject.supabase.co',
    'https://user@testproject.supabase.co',
    `${url}.example.org`,
    `${url}@example.org`,
    `${url}:443`,
    `${url}/auth/v1`,
    `${url}/..`,
    `${url}#fragment`,
    `${url}?query`,
  ])('rejects unsafe project URLs %#', (badUrl) => {
    expect(readSupabaseConfig(badUrl, key)).toBeUndefined();
  });

  it.each([undefined, '', 'sb_secret_synthetic', 'legacy.token.value', 'sb_publishable_', `${key} extra`])(
    'rejects missing, privileged and malformed keys %#',
    (badKey) => {
      expect(readSupabaseConfig(url, badKey)).toBeUndefined();
    },
  );
});

describe('minimal signed-in user', () => {
  it('allows a verified user with or without an email address', () => {
    expect(isMeResponse({ user })).toBe(true);
    expect(isMeResponse({ user: { ...user, email: null } })).toBe(true);
  });

  it.each([
    null,
    [],
    {},
    { user: { id: user.id } },
    { user: { ...user, id: 'invalid' } },
    { user, access_token: 'unexpected' },
    { user: { ...user, app_metadata: {} } },
    ...[1, '', 'bad', 'bad@@example.org', 'bad\n@example.org', `${'a'.repeat(255)}@example.org`].map(
      (email) => ({ user: { ...user, email } }),
    ),
  ])('rejects invalid or overbroad identity responses %#', (value) => {
    expect(isMeResponse(value)).toBe(false);
  });
});
