import { type ApiError, isMeResponse } from '@adaptiveai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from './app';
import { handleHostedRequest } from './hosted/app';
import { createLocalHandler } from './local/app';

const origin = 'http://localhost:5173';
const api = 'http://localhost/api/v1';
const ownerId = '32cf5bc2-c9e8-486c-a217-67f5ab359c93';
const env = {
  GEMINI_OWNER_ID: ownerId,
  ALLOWED_ORIGINS: origin,
  SUPABASE_URL: 'https://testproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
};
const authorization = 'Bearer synthetic.access.token';
const user = {
  id: ownerId,
  email: 'person@example.org',
  aud: 'authenticated',
  role: 'authenticated',
  is_anonymous: false,
};
const me = (signal: AbortSignal | null = null) =>
  new Request(`${api}/me`, { headers: { Origin: origin, Authorization: authorization }, signal });
const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  upstream.mockReset();
});

async function expectFailure(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  if (status === 401) expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
  const body = (await response.json()) as ApiError;
  expect(body.error.code).toBe(code);
  expect(body.error.requestId).toBe(response.headers.get('X-Request-Id'));
  expect(JSON.stringify(body)).not.toMatch(/PRIVATE|synthetic|sb_publishable|person@example/);
}

describe.each([
  { entry: 'default', handle: handleRequest, chatPath: 'demo/chat' },
  { entry: 'hosted', handle: handleHostedRequest, chatPath: 'demo/chat' },
  { entry: 'local', handle: createLocalHandler(), chatPath: 'local/chat' },
])('$entry identity route', ({ handle, chatPath }) => {
  it('only forwards the bearer and configured key, returning the verified ID and email', async () => {
    upstream.mockResolvedValueOnce(
      Response.json({
        ...user,
        app_metadata: { provider: 'email' },
        user_metadata: { id: 'PRIVATE' },
        identities: [{ access_token: 'PRIVATE' }],
      }),
    );
    const request = new Request(`${api}/me?user_id=forged&url=https://example.org`, {
      headers: { Origin: origin, Authorization: authorization, apikey: 'forged', Cookie: 'PRIVATE' },
    });
    const response = await handle(request, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body).toEqual({ user: { id: user.id, email: user.email } });
    expect(isMeResponse(body)).toBe(true);
    expect(upstream).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledWith(`${env.SUPABASE_URL}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: authorization },
      redirect: 'manual',
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    });
  });

  it('allows the authorization preflight for GET /me and keeps guest routes separate', async () => {
    const preflight = (path: string, method: string, headers = 'Authorization') =>
      handle(
        new Request(`${api}/${path}`, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': method,
            'Access-Control-Request-Headers': headers,
          },
        }),
        env,
      );
    const allowed = await preflight('me', 'GET');
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('Access-Control-Allow-Headers')).toBe('authorization');
    expect(allowed.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(allowed.headers.has('Access-Control-Allow-Credentials')).toBe(false);
    expect((await preflight('me', 'POST')).status).toBe(400);
    expect((await preflight('me', 'GET', 'Authorization, X-User')).status).toBe(400);
    expect((await preflight(chatPath, 'POST')).status).toBe(400);
    expect((await preflight('runtime', 'GET')).status).toBe(400);
    expect((await preflight('health', 'GET')).status).toBe(400);
    const denied = await handle(
      new Request(`${api}/me`, {
        headers: { Origin: 'http://localhost:5174', Authorization: authorization },
      }),
      env,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.has('Access-Control-Allow-Origin')).toBe(false);
    const unsupported = await handle(new Request(`${api}/me`, { method: 'POST' }), env);
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get('Allow')).toBe('GET, OPTIONS');
    expect((await handle(new Request(`${api}/auth/v1/user`), env)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('reports configuration only on health, without contacting Supabase', async () => {
    const response = await handle(new Request(`${api}/health`), env);
    const body = await response.json();
    expect(body).toMatchObject({ dependencies: { supabase: 'configured' } });
    expect(JSON.stringify(body)).not.toMatch(/sb_publishable|testproject/);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('Supabase identity verification', () => {
  it.each([
    '',
    'Basic abc',
    'Bearer invalid',
    'Bearer a.b.',
    'Bearer a.b.c, Bearer x.y.z',
    'Bearer a.b.c d',
    `Bearer a.b.${'c'.repeat(8_192)}`,
  ])('rejects missing or malformed credentials before making a request %#', async (header) => {
    const headers = new Headers({ Cookie: 'access_token=forged', 'X-User-Id': user.id });
    if (header) headers.set('Authorization', header);
    const request = new Request(`${api}/me?access_token=forged`, { headers });
    await expectFailure(await handleRequest(request, env), 401, 'AUTH_REQUIRED');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('fails closed without a safe project URL and publishable key', async () => {
    for (const config of [
      { ALLOWED_ORIGINS: origin },
      { ...env, SUPABASE_URL: 'https://example.org' },
      { ...env, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_synthetic' },
    ]) {
      await expectFailure(await handleRequest(me(), config), 503, 'AUTH_NOT_CONFIGURED');
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('checks each call independently and handles users without an email address', async () => {
    upstream
      .mockResolvedValueOnce(Response.json({ ...user, email: null }))
      .mockResolvedValueOnce(new Response('PRIVATE', { status: 401 }));
    expect(await (await handleRequest(me(), env)).json()).toEqual({ user: { id: user.id, email: null } });
    await expectFailure(await handleRequest(me(), env), 401, 'AUTH_REQUIRED');
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it.each([{ is_anonymous: true }, { role: 'service_role' }, { aud: 'other' }])(
    'refuses a user outside the signed-in audience %#',
    async (override) => {
      upstream.mockResolvedValueOnce(Response.json({ ...user, ...override }));
      await expectFailure(await handleRequest(me(), env), 401, 'AUTH_REQUIRED');
    },
  );

  it.each([400, 401, 403, 302, 429, 500])(
    'masks upstream HTTP %i without following redirects',
    async (status) => {
      upstream.mockResolvedValueOnce(
        new Response('PRIVATE', { status, headers: { Location: 'https://example.org' } }),
      );
      const denied = [400, 401, 403].includes(status);
      await expectFailure(
        await handleRequest(me(), env),
        denied ? 401 : 503,
        denied ? 'AUTH_REQUIRED' : 'AUTH_UNAVAILABLE',
      );
      expect(upstream).toHaveBeenCalledOnce();
    },
  );

  it.each([
    Response.json({}),
    Response.json({ ...user, is_anonymous: undefined }),
    Response.json({ ...user, id: 'PRIVATE' }),
    Response.json({ ...user, email: 123 }),
    Response.json({ ...user, data: 'x'.repeat(65_536) }),
    new Response('PRIVATE'),
    new Response('{', { headers: { 'Content-Type': 'application/json' } }),
  ])('masks malformed, non-JSON and oversized user records %#', async (invalid) => {
    upstream.mockResolvedValueOnce(invalid);
    await expectFailure(await handleRequest(me(), env), 503, 'AUTH_UNAVAILABLE');
  });

  it('masks network errors', async () => {
    upstream.mockRejectedValueOnce(new Error('PRIVATE'));
    await expectFailure(await handleRequest(me(), env), 503, 'AUTH_UNAVAILABLE');
  });

  it('propagates cancellation and clears the deadline', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    upstream.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('PRIVATE')));
        }),
    );
    const result = handleRequest(me(controller.signal), env);
    controller.abort();
    await expectFailure(await result, 408, 'REQUEST_CANCELLED');
    await expectFailure(await handleRequest(me(controller.signal), env), 408, 'REQUEST_CANCELLED');
    expect(upstream).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds time spent waiting for the response body and releases the reader', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    upstream.mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
    const result = handleRequest(me(), env);
    await vi.advanceTimersByTimeAsync(5_000);
    await expectFailure(await result, 503, 'AUTH_UNAVAILABLE');
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
