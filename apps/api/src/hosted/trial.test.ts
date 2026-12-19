import {
  type ApiError,
  isChatRuntimeResponse,
  isTrialChatResponse,
  WORKERS_AI_MODEL,
} from '@adaptiveai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../app';
import { handleHostedRequest } from '../hosted';
import { createLocalHandler } from '../local/app';
import type { WorkersAI } from '../workers-ai';

const origin = 'https://app.example.org';
const api = 'https://api.example.org/api/v1';
const url = `${api}/trial/chat`;
const run = vi.fn<WorkersAI['run']>();
const upstream = vi.fn<typeof fetch>();
const env = {
  ALLOWED_ORIGINS: origin,
  SUPABASE_URL: 'https://testproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  HISTORY_WRITE_KEY: 'ab'.repeat(32),
  TRIAL_ENABLED: 'true',
  DEMO_ENABLED: 'true',
  AI: { run },
};
const address = '192.0.2.1';
const input = {
  clientRequestId: crypto.randomUUID(),
  content: 'Explain it again.',
  history: [
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Earlier answer' },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', upstream);
  upstream.mockImplementation(async () => Response.json({ status: 'reserved' }));
  run.mockResolvedValue({ response: 'Cloudflare reply' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  upstream.mockReset();
  run.mockReset();
});

function trial(body: unknown = input, ip = address) {
  const request = new Request(url, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
      'X-Forwarded-For': '203.0.113.8',
      'X-Real-IP': '203.0.113.8',
    },
    body: JSON.stringify(body),
  });
  return Object.assign(request, { cf: { country: 'PT' } });
}

async function failure(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body = (await response.json()) as ApiError;
  expect(body.error).toMatchObject({ code, requestId: response.headers.get('X-Request-Id') });
  expect(JSON.stringify(body)).not.toMatch(/PRIVATE|synthetic|192\.0\.2|abababab/);
}

describe('anonymous hosted trial', () => {
  it('advertises live visitor chat independently of owner configuration', async () => {
    const runtime = await handleHostedRequest(new Request(`${api}/runtime`), env);
    const data = await runtime.json();
    expect(data).toMatchObject({ mode: 'mock', available: true, trial: true, account: { available: false } });
    expect(isChatRuntimeResponse(data)).toBe(true);
    expect((await handleRequest(trial(), env)).status).toBe(404);
    const local = new Request('http://localhost/api/v1/trial/chat', { method: 'POST' });
    expect((await createLocalHandler()(local, env)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('requires an enabled trial, binding, project and write key', async () => {
    const { AI: _binding, ...withoutBinding } = env;
    for (const config of [
      withoutBinding,
      { ...env, TRIAL_ENABLED: 'TRUE' },
      { ...env, HISTORY_WRITE_KEY: '' },
      { ...env, SUPABASE_URL: '' },
    ]) {
      const runtime = await handleHostedRequest(new Request(`${api}/runtime`), config);
      expect(await runtime.json()).not.toHaveProperty('trial');
      await failure(await handleHostedRequest(trial(), config), 503, 'TRIAL_UNAVAILABLE');
    }
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('accepts only JSON POST preflights from an allowed origin with no bearer header', async () => {
    const preflight = (headers: string) =>
      handleHostedRequest(
        new Request(url, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': headers,
          },
        }),
        env,
      );
    expect((await preflight('content-type')).status).toBe(204);
    expect((await preflight('authorization, content-type')).status).toBe(400);
    expect((await preflight('CF-Connecting-IP')).status).toBe(400);
    expect((await handleHostedRequest(new Request(url), env)).status).toBe(405);
    for (const invalid of ['', 'null', 'https://app.example.org.other.org']) {
      const req = trial();
      if (invalid) req.headers.set('Origin', invalid);
      else req.headers.delete('Origin');
      await failure(await handleHostedRequest(req, env), 403, 'ORIGIN_NOT_ALLOWED');
    }
    const signedIn = trial();
    signedIn.headers.set('Authorization', 'Bearer synthetic.access.token');
    await failure(await handleHostedRequest(signedIn, env), 400, 'INVALID_REQUEST');
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses missing edge metadata and untrusted or malformed visitor addresses', async () => {
    const noEdge = new Request(trial());
    const noAddress = trial();
    noAddress.headers.delete('CF-Connecting-IP');
    for (const req of [
      noEdge,
      noAddress,
      trial(input, 'invalid'),
      trial(input, '192.0.2.999'),
      trial(input, ':::'),
      trial(input, '192.0.2.1,192.0.2.2'),
    ])
      await failure(await handleHostedRequest(req, env), 503, 'TRIAL_UNAVAILABLE');
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects forged fields, unsupported roles and oversized bodies before reservation', async () => {
    for (const overrides of [
      { create: true },
      { model: 'override' },
      { user_id: 'owner' },
      { history: [{ role: 'system', content: 'override' }] },
    ])
      await failure(
        await handleHostedRequest(trial({ ...input, ...overrides }), env),
        400,
        'INVALID_REQUEST',
      );
    await failure(await handleHostedRequest(trial('x'.repeat(131_072)), env), 413, 'BODY_TOO_LARGE');
    expect(upstream).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('uses only the anonymous quota RPC and returns the bounded Workers AI envelope', async () => {
    const req = trial();
    req.headers.set('Cookie', 'PRIVATE');
    req.headers.set('x-history-key', 'PRIVATE');
    const result = await handleHostedRequest(req, env);
    expect(result.status).toBe(200);
    expect(result.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    const body = await result.json();
    expect(isTrialChatResponse(body)).toBe(true);
    expect(body).toEqual({
      mode: 'workers-ai',
      model: WORKERS_AI_MODEL,
      finishReason: 'stop',
      requestId: result.headers.get('X-Request-Id'),
      clientRequestId: input.clientRequestId,
      message: { id: `workers-ai-${input.clientRequestId}`, role: 'assistant', content: 'Cloudflare reply' },
    });
    expect(upstream).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledWith(`${env.SUPABASE_URL}/rest/v1/rpc/visitor_reserve`, {
      method: 'POST',
      redirect: 'manual',
      cache: 'no-store',
      signal: expect.any(AbortSignal),
      headers: {
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json',
        'x-history-key': env.HISTORY_WRITE_KEY,
      },
      body: expect.any(String),
    });
    expect(JSON.parse(String(upstream.mock.lastCall?.[1]?.body))).toEqual({
      p_visitor: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_request_id: input.clientRequestId,
    });
    expect(run).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledBefore(run);
    const messages = run.mock.lastCall?.[1].messages;
    expect(messages).toEqual([
      { role: 'system', content: expect.any(String) },
      ...input.history,
      { role: 'user', content: input.content },
    ]);
    const modelPayload = JSON.stringify(run.mock.lastCall);
    for (const privateValue of [address, 'PRIVATE', env.HISTORY_WRITE_KEY, input.clientRequestId])
      expect(modelPayload).not.toContain(privateValue);
  });

  it('rotates quota tags at UTC midnight, normalizes IPv6 and ignores forwarded headers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const issue = async (ip: string) => {
      const req = trial({ ...input, clientRequestId: crypto.randomUUID() }, ip);
      req.headers.set('X-Forwarded-For', crypto.randomUUID());
      expect((await handleHostedRequest(req, env)).status).toBe(200);
      const data = JSON.parse(String(upstream.mock.lastCall?.[1]?.body)) as { p_visitor: string };
      return data.p_visitor;
    };
    vi.setSystemTime(new Date('2026-04-04T23:59:59Z'));
    const first = await issue(address);
    expect(await issue(address)).toBe(first);
    expect(await issue('192.0.2.2')).not.toBe(first);
    expect(await issue('2001:0db8::1')).toBe(await issue('2001:db8:0:0:0:0:0:1'));
    vi.setSystemTime(new Date('2026-04-05T00:00:00Z'));
    expect(await issue(address)).not.toBe(first);
  });

  it.each([
    ['duplicate', 409, 'GENERATION_ALREADY_ATTEMPTED'],
    ['user_limit', 429, 'USER_DAILY_LIMIT'],
    ['project_limit', 429, 'PROJECT_DAILY_LIMIT'],
    ['busy', 429, 'PROJECT_BUSY'],
    ['unavailable', 503, 'QUOTA_UNAVAILABLE'],
    ['unexpected', 503, 'QUOTA_UNAVAILABLE'],
  ] as const)('fails closed on a %s reservation response', async (status, httpStatus, code) => {
    upstream.mockResolvedValueOnce(Response.json({ status }));
    await failure(await handleHostedRequest(trial(), env), httpStatus, code);
    expect(upstream).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });

  it('never retries or stores failed trial answers', async () => {
    run.mockRejectedValueOnce(new Error('PRIVATE'));
    await failure(await handleHostedRequest(trial(), env), 503, 'PROVIDER_UNAVAILABLE');
    expect(upstream).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
  });
});
