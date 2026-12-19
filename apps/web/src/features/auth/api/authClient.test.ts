import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifySession } from './authClient';

const createClient = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', () => ({ createClient }));

const user = { id: '00000000-0000-4000-8000-000000000001', email: 'account@example.test' };
const request = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', request);
  vi.stubEnv('VITE_API_BASE_URL', '');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('passwordless email sign-in', () => {
  const exchangeCodeForSession = vi.fn();
  const signInWithOtp = vi.fn();
  const replaceState = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://testproject.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    createClient.mockReturnValue({ auth: { exchangeCodeForSession, signInWithOtp } });
    exchangeCodeForSession.mockResolvedValue({ error: null });
  });

  function navigate(path: string) {
    vi.stubGlobal('window', {
      location: new URL(path, 'https://app.example.test'),
      history: { state: { page: 1 }, replaceState },
    });
  }

  it('requests a link only on submission with a fixed callback, ignoring unrelated codes and anchors', async () => {
    navigate('/?code=unrelated&next=https://other.example.test#message-input');
    const { getBrowserAuth, requestSignInLink } = await import('./authClient');
    const browser = await getBrowserAuth();
    expect(browser).toBeTruthy();
    if (!browser) throw new Error('Missing client');
    expect(signInWithOtp).not.toHaveBeenCalled();
    await requestSignInLink(browser.auth, ' account@example.test ');
    expect(signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email: user.email,
      options: { emailRedirectTo: 'https://app.example.test/auth/callback', shouldCreateUser: false },
    });
    expect(createClient.mock.calls[0]?.[2].auth).toMatchObject({
      flowType: 'pkce',
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
    });
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('removes callback data before exchange and shares the one-time exchange across mounts', async () => {
    navigate('/auth/callback?code=once&next=https://other.example.test#other');
    const { getBrowserAuth } = await import('./authClient');
    const [first, second] = await Promise.all([getBrowserAuth(), getBrowserAuth()]);
    expect(first?.callbackFailed).toBe(false);
    expect(second).toBe(first);
    expect(replaceState).toHaveBeenCalledWith({ page: 1 }, '', '/');
    expect(replaceState).toHaveBeenCalledBefore(exchangeCodeForSession);
    expect(exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('once');
  });

  it('blocks redirects on SDK requests that could forward credentials', async () => {
    navigate('/');
    const { getBrowserAuth } = await import('./authClient');
    await getBrowserAuth();
    const sdkFetch = createClient.mock.calls[0]?.[2].global.fetch;
    await sdkFetch('https://testproject.supabase.co/auth/v1/token?grant_type=pkce', {
      method: 'POST',
    });
    expect(request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: 'error' }));
  });

  it.each([
    '?code=unsafe&error=access_denied',
    '?code=unsafe#error_description=declined',
    '#access_token=unexpected&refresh_token=unexpected',
    '?code=one&code=two',
    '',
  ])('cleans an unsuccessful callback without attempting an exchange (%s)', async (suffix) => {
    navigate(`/auth/callback${suffix}`);
    const { getBrowserAuth } = await import('./authClient');
    expect((await getBrowserAuth())?.callbackFailed).toBe(true);
    expect(replaceState).toHaveBeenCalledWith({ page: 1 }, '', '/');
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('handles a failed exchange without exposing provider diagnostics', async () => {
    navigate('/auth/callback?code=expired');
    exchangeCodeForSession.mockRejectedValue(new Error('private diagnostic'));
    const { getBrowserAuth } = await import('./authClient');
    expect((await getBrowserAuth())?.callbackFailed).toBe(true);
    expect(replaceState).toHaveBeenCalledOnce();
  });

  it('keeps auth optional and still strips callback parameters', async () => {
    navigate('/auth/callback?code=unexpected');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', undefined);
    const { getBrowserAuth } = await import('./authClient');
    expect(await getBrowserAuth()).toBeNull();
    expect(replaceState).toHaveBeenCalledOnce();
    expect(createClient).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('Worker identity check', () => {
  const signal = new AbortController().signal;

  it.each(['', 'https://api.example.test/', 'http://localhost:8787'])(
    'sends only the session bearer token to the configured endpoint (%s)',
    async (origin) => {
      vi.stubEnv('VITE_API_BASE_URL', origin);
      request.mockResolvedValue(Response.json({ user }));
      await expect(verifySession('synthetic', signal)).resolves.toEqual({ user });
      expect(request).toHaveBeenCalledWith(`${origin.replace(/\/$/, '')}/api/v1/me`, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: 'Bearer synthetic' },
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      });
    },
  );

  it.each(['http://api.example.test', '//api.example.test', 'https://bad@api.example.test'])(
    'refuses an unsafe API origin (%s)',
    async (origin) => {
      vi.stubEnv('VITE_API_BASE_URL', origin);
      await expect(verifySession('synthetic', signal)).resolves.toBe('unavailable');
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('distinguishes rejection from temporary failures and malformed responses', async () => {
    request
      .mockResolvedValueOnce(new Response('private diagnostic', { status: 401 }))
      .mockResolvedValueOnce(new Response('internal', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ user, secret: 'private' }))
      .mockRejectedValueOnce(new TypeError('offline'));
    await expect(verifySession('synthetic', signal)).resolves.toBe('rejected');
    for (let i = 0; i < 3; i++) {
      await expect(verifySession('synthetic', signal)).resolves.toBe('unavailable');
    }
  });
});
