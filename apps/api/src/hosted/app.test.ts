import { type ApiError, isChatRuntimeResponse } from '@adaptiveai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../app';
import hosted, { handleHostedRequest } from '../hosted';
import { DEFAULT_GEMINI_MODEL } from '../providers/gemini';

const origin = 'https://app.example.org';
const api = 'https://api.example.org/api/v1';
const env = {
  ALLOWED_ORIGINS: origin,
  DEMO_ENABLED: 'true',
  SUPABASE_URL: 'https://testproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  HISTORY_WRITE_KEY: 'ab'.repeat(32),
  HOSTED_GEMINI_ENABLED: 'true',
  GEMINI_OWNER_ID: crypto.randomUUID(),
  GEMINI_ALLOWED_COUNTRIES: 'CA, US',
  GEMINI_API_KEY: 'synthetic-provider-key',
};
const authorization = 'Bearer synthetic.access.token';
const account = {
  id: env.GEMINI_OWNER_ID,
  email: 'person@example.org',
  email_confirmed_at: '2026-01-02T03:04:05.123456Z',
  role: 'authenticated',
  aud: 'authenticated',
  is_anonymous: false,
};
const id = crypto.randomUUID();
const messages = `/conversations/${id}/messages`;
const prompt = { clientRequestId: crypto.randomUUID(), content: 'What did I ask about?', create: false };
const consent = { ...prompt, acceptGemini: true };
const prior = {
  id: crypto.randomUUID(),
  sequence: 1,
  content: 'Color?',
  response: 'Blue.',
  truncated: false,
};
const prepared = { turn: null, history: [prior] };
const saved = {
  id: prompt.clientRequestId,
  sequence: 3,
  content: prompt.content,
  response: 'Color.',
  truncated: false,
};
const reservation = { status: 'reserved' };
const answer = {
  candidates: [{ content: { role: 'model', parts: [{ text: saved.response }] }, finishReason: 'STOP' }],
};
const upstream = vi.fn<typeof fetch>();
const rpc = `${env.SUPABASE_URL}/rest/v1/rpc`;
const gemini = `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`;

beforeEach(() => {
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  upstream.mockReset();
});

function request(path: string, country: string | null, data?: unknown, signal: AbortSignal | null = null) {
  const request = new Request(api + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {
      Origin: origin,
      'CF-IPCountry': 'US',
      Authorization: authorization,
      ...(data !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(data !== undefined && { body: JSON.stringify(data) }),
    signal,
  });
  if (country) Object.assign(request, { cf: { country } });
  return request;
}
const send = (body: unknown = consent) => request(messages, 'US', body);
function respond(...replies: unknown[]) {
  for (const value of replies) upstream.mockResolvedValueOnce(Response.json(value));
}

async function failure(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body = (await response.json()) as ApiError;
  expect(body.error).toMatchObject({ code, requestId: response.headers.get('X-Request-Id') });
  expect(JSON.stringify(body)).not.toMatch(/PRIVATE|synthetic|person@example|abababab/);
}

describe('hosted account eligibility', () => {
  it('advertises separate account availability without credentials or network probes', async () => {
    const expected = { mode: 'mock', model: 'adaptiveai-mock-v1', available: true };
    const runtime = await hosted.fetch(request('/runtime', 'US'), env);
    const data = await runtime.json();
    expect(data).toEqual({
      ...expected,
      account: { mode: 'gemini', model: DEFAULT_GEMINI_MODEL, available: true },
    });
    expect(isChatRuntimeResponse(data)).toBe(true);
    const health = await hosted.fetch(request('/health', null), env);
    expect(await health.json()).toEqual({
      service: 'adaptiveai-api',
      status: 'ok',
      stage: 'hosted-gemini',
      mode: 'mock',
      dependencies: { supabase: 'configured', gemini: 'configured' },
    });
    expect(await (await handleRequest(request('/runtime', 'US'), env)).json()).toEqual(expected);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('keeps guest chat scripted and never exposes the local chat path', async () => {
    vi.useFakeTimers();
    const guest = request('/demo/chat', null, { clientRequestId: prompt.clientRequestId, content: 'Hello' });
    guest.headers.delete('Authorization');
    const pending = handleHostedRequest(guest, env);
    await vi.runAllTimersAsync();
    expect(await (await pending).json()).toMatchObject({ mode: 'mock', model: 'adaptiveai-mock-v1' });
    const local = await handleHostedRequest(request('/local/chat', 'US', consent), env);
    expect(local.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    { HOSTED_GEMINI_ENABLED: 'TRUE' },
    { HOSTED_GEMINI_ENABLED: 'false' },
    { GEMINI_API_KEY: '' },
    { GEMINI_API_KEY: 'space in key' },
    { GEMINI_ALLOWED_COUNTRIES: '' },
    { GEMINI_ALLOWED_COUNTRIES: 'US,*' },
    { HISTORY_WRITE_KEY: '' },
    { HISTORY_WRITE_KEY: 'A'.repeat(64) },
  ])('refuses incomplete or ambiguous configuration %#', async (override) => {
    const config = { ...env, ...override };
    const runtime = await handleHostedRequest(request('/runtime', 'US'), config);
    expect(await runtime.json()).toMatchObject({
      available: true,
      account: { available: false, reason: 'configuration' },
    });
    respond(account);
    await failure(await handleHostedRequest(send(), config), 503, 'CHAT_UNAVAILABLE');
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('fails closed without exactly one valid owner ID while keeping the guest demo available', async () => {
    const { GEMINI_OWNER_ID, ...withoutOwner } = env;
    for (const config of [
      withoutOwner,
      { ...env, GEMINI_OWNER_ID: 'not-an-id' },
      { ...env, GEMINI_OWNER_ID: `${GEMINI_OWNER_ID},${crypto.randomUUID()}` },
    ]) {
      const runtime = await handleHostedRequest(request('/runtime', 'US'), config);
      expect(await runtime.json()).toMatchObject({
        available: true,
        account: { available: false, reason: 'configuration' },
      });
      for (const action of [request('/me', 'US'), request('/conversations', 'US'), send()]) {
        respond(account);
        await failure(await handleHostedRequest(action, config), 403, 'ACCOUNT_RESTRICTED');
      }
    }
    expect(upstream).toHaveBeenCalledTimes(9);
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
  });

  it('checks the verified subject once for every account route before accessing storage or Gemini', async () => {
    const foreign = { ...account, id: crypto.randomUUID(), user_metadata: { id: account.id } };
    const thread = `/conversations/${id}`;
    const actions = [
      request('/me', 'US'),
      request('/conversations', 'US'),
      request(messages, 'US'),
      send(),
      new Request(request(thread, 'US', { title: 'Forbidden' }), { method: 'PATCH' }),
      new Request(request(thread, 'US'), { method: 'DELETE' }),
    ];
    for (const action of actions) {
      action.headers.set('X-User-Id', account.id);
      respond(foreign);
      const response = await handleHostedRequest(action, env);
      expect(await response.clone().text()).not.toContain(account.id);
      await failure(response, 403, 'ACCOUNT_RESTRICTED');
    }
    expect(upstream).toHaveBeenCalledTimes(actions.length);
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
    respond(foreign);
    expect((await handleRequest(request('/me', 'US'), env)).status).toBe(200);
  });

  it('disables account generation without an Auth project', async () => {
    const config = { ...env, SUPABASE_URL: '' };
    const runtime = await handleHostedRequest(request('/runtime', 'US'), config);
    expect(await runtime.json()).toMatchObject({ account: { available: false, reason: 'configuration' } });
    await failure(await handleHostedRequest(send(), config), 503, 'AUTH_NOT_CONFIGURED');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('denies absent, unlisted, unknown and excluded countries even with a forged header or misconfigured list', async () => {
    const blocked =
      'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO CH GB AX GF GP MQ YT RE MF XX ZZ'.split(
        ' ',
      );
    const config = { ...env, GEMINI_ALLOWED_COUNTRIES: ['US', ...blocked].join(',') };
    for (const country of [null, 'CA', 'T1', ...blocked]) {
      const runtime = await handleHostedRequest(request('/runtime', country), config);
      expect(await runtime.json()).toMatchObject({
        available: true,
        account: { available: false, reason: 'region' },
      });
      respond(account);
      await failure(
        await handleHostedRequest(request(messages, country, consent), config),
        403,
        'REGION_UNAVAILABLE',
      );
    }
    const flagged = Object.assign(send(), { cf: { country: 'US', isEUCountry: '1' } });
    respond(account);
    await failure(await handleHostedRequest(flagged, env), 403, 'REGION_UNAVAILABLE');
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
  });

  it('never sends guest, anonymous or unverified identities to history or generation', async () => {
    const signedOut = send();
    signedOut.headers.delete('Authorization');
    await failure(await handleHostedRequest(signedOut, env), 401, 'AUTH_REQUIRED');
    expect(upstream).not.toHaveBeenCalled();
    respond({ ...account, is_anonymous: true });
    await failure(await handleHostedRequest(send(), env), 401, 'AUTH_REQUIRED');
    for (const override of [
      { email: null },
      { email_confirmed_at: 'invalid' },
      { email_confirmed_at: null },
      {
        email_confirmed_at: undefined,
        user_metadata: { email_verified: true },
        confirmed_at: account.email_confirmed_at,
      },
    ]) {
      respond({ ...account, ...override });
      await failure(await handleHostedRequest(send(), env), 403, 'EMAIL_UNVERIFIED');
    }
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
  });

  it('requires explicit consent on each message and refuses privileged inputs', async () => {
    respond(account);
    await failure(await handleHostedRequest(send(prompt), env), 403, 'GEMINI_CONSENT_REQUIRED');
    for (const override of [
      { acceptGemini: 'true' },
      { acceptGemini: false },
      { history: [] },
      { model: 'other' },
    ]) {
      respond(account);
      await failure(
        await handleHostedRequest(send({ ...consent, ...override }), env),
        400,
        'INVALID_REQUEST',
      );
    }
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
  });

  it('keeps previously saved conversations readable in blocked regions', async () => {
    const page = {
      conversation: { id, title: 'Color', updatedAt: account.email_confirmed_at },
      turns: [prior],
      nextBefore: null,
    };
    respond(account, page);
    const result = await handleHostedRequest(request(messages, null), env);
    expect(await result.json()).toEqual(page);
    expect(upstream).toHaveBeenCalledTimes(2);
  });
});

describe('durable hosted Gemini reservations', () => {
  it('reserves one attempt after loading owned history and persists only a provider reply', async () => {
    respond(account, prepared, reservation, answer, saved);
    const result = await handleHostedRequest(send(), env);
    expect(await result.json()).toEqual(saved);
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([
      `${env.SUPABASE_URL}/auth/v1/user`,
      `${rpc}/history_prepare`,
      `${rpc}/gemini_reserve`,
      gemini,
      `${rpc}/history_append`,
    ]);
    const reserve = upstream.mock.calls[2]?.[1];
    expect(reserve).toEqual({
      method: 'POST',
      redirect: 'manual',
      cache: 'no-store',
      signal: expect.any(AbortSignal),
      headers: {
        Authorization: authorization,
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json',
        'x-history-key': env.HISTORY_WRITE_KEY,
      },
      body: JSON.stringify({ p_request_id: prompt.clientRequestId }),
    });
    const model = upstream.mock.calls[3]?.[1];
    expect(model?.headers).toEqual({
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY,
    });
    expect(JSON.parse(String(model?.body))).toEqual({
      systemInstruction: { parts: [{ text: expect.stringContaining('AdaptiveAI') }] },
      contents: [
        { role: 'user', parts: [{ text: prior.content }] },
        { role: 'model', parts: [{ text: prior.response }] },
        { role: 'user', parts: [{ text: prompt.content }] },
      ],
      generationConfig: { maxOutputTokens: 1_024 },
    });
    expect(JSON.parse(String(upstream.mock.calls[4]?.[1]?.body))).toEqual({
      p_id: id,
      p_request_id: prompt.clientRequestId,
      p_content: prompt.content,
      p_create: false,
      p_response: saved.response,
      p_truncated: false,
      p_model: DEFAULT_GEMINI_MODEL,
      p_sequence: prior.sequence,
    });
  });

  it('returns an existing result or ownership error before spending quota', async () => {
    respond(account, { turn: saved, history: [] }, account, { error: 'not_found' });
    expect(await (await handleHostedRequest(send(), env)).json()).toEqual(saved);
    await failure(await handleHostedRequest(send(), env), 404, 'NOT_FOUND');
    expect(upstream).toHaveBeenCalledTimes(4);
    expect(upstream.mock.calls[1]?.[0]).toBe(`${rpc}/history_prepare`);
    expect(upstream.mock.calls[3]?.[0]).toBe(`${rpc}/history_prepare`);
  });

  it.each([
    ['duplicate', 409, 'GENERATION_ALREADY_ATTEMPTED'],
    ['user_limit', 429, 'USER_DAILY_LIMIT'],
    ['project_limit', 429, 'PROJECT_DAILY_LIMIT'],
    ['busy', 429, 'PROJECT_BUSY'],
    ['unavailable', 503, 'QUOTA_UNAVAILABLE'],
    ['unknown', 503, 'QUOTA_UNAVAILABLE'],
  ] as const)('handles reservation status %s without generation', async (status, httpStatus, code) => {
    respond(account, prepared, { status });
    await failure(await handleHostedRequest(send(), env), httpStatus, code);
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(upstream.mock.lastCall?.[0]).toBe(`${rpc}/gemini_reserve`);
  });

  it('refuses malformed, failed or oversized reservations without leaking their contents', async () => {
    for (const result of [
      Response.json({ status: 'reserved', error: 'PRIVATE' }),
      Response.json(null),
      Response.json('reserved'),
      Response.json({ status: 'PRIVATE'.repeat(200) }),
      new Response('PRIVATE', { status: 500 }),
      new Response('PRIVATE', { status: 307, headers: { Location: 'https://other.example.org' } }),
    ]) {
      respond(account, prepared);
      upstream.mockResolvedValueOnce(result);
      await failure(await handleHostedRequest(send(), env), 503, 'QUOTA_UNAVAILABLE');
      expect(upstream.mock.lastCall?.[0]).toBe(`${rpc}/gemini_reserve`);
    }
  });

  it('does not retry or append after provider failure, and honors a duplicate reservation on replay', async () => {
    respond(account, prepared, reservation);
    upstream.mockResolvedValueOnce(new Response('PRIVATE', { status: 503 }));
    await failure(await handleHostedRequest(send(), env), 503, 'PROVIDER_UNAVAILABLE');
    respond(account, prepared, { status: 'duplicate' });
    await failure(await handleHostedRequest(send(), env), 409, 'GENERATION_ALREADY_ATTEMPTED');
    expect(upstream.mock.calls.filter(([url]) => url === gemini)).toHaveLength(1);
    expect(upstream).toHaveBeenCalledTimes(7);
  });

  it('does not contact Gemini if the request is cancelled while waiting on a reservation', async () => {
    const controller = new AbortController();
    respond(account, prepared);
    upstream.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json(reservation);
    });
    const result = await handleHostedRequest(request(messages, 'US', consent, controller.signal), env);
    await failure(result, 408, 'REQUEST_CANCELLED');
    expect(upstream).toHaveBeenCalledTimes(3);
  });
});

describe('owner provider selection', () => {
  const withWorkers = { ...prompt, acceptWorkersAI: true };
  const ai = () => ({ run: vi.fn().mockResolvedValue({ response: 'Cloudflare reply' }) });
  const model = '@cf/openai/gpt-oss-20b';

  it('advertises only the account provider chosen for the current region', async () => {
    const config = { ...env, AI: ai(), TRIAL_ENABLED: 'true' };
    for (const country of ['PT', 'GB', 'CH', 'NO', null]) {
      const result = await handleHostedRequest(request('/runtime', country), config);
      const data = await result.json();
      expect(data).toMatchObject({ trial: true, account: { mode: 'workers-ai', model, available: true } });
      expect(isChatRuntimeResponse(data)).toBe(true);
    }
    const result = await handleHostedRequest(request('/runtime', 'US'), config);
    expect(await result.json()).toMatchObject({
      trial: true,
      account: { mode: 'gemini', model: DEFAULT_GEMINI_MODEL, available: true },
    });
    expect(upstream).not.toHaveBeenCalled();
    expect(config.AI.run).not.toHaveBeenCalled();
  });

  it('keeps owner chats on the account budget and saves the chosen model with its answer', async () => {
    const config = { ...env, AI: ai() };
    const previous = { ...saved, response: 'Cloudflare reply' };
    respond(account, prepared, reservation, previous, account, { turn: previous, history: [] });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await handleHostedRequest(request(messages, 'PT', withWorkers), config);
      expect(await result.json()).toEqual(previous);
    }
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([
      `${env.SUPABASE_URL}/auth/v1/user`,
      `${rpc}/history_prepare`,
      `${rpc}/gemini_reserve`,
      `${rpc}/history_append`,
      `${env.SUPABASE_URL}/auth/v1/user`,
      `${rpc}/history_prepare`,
    ]);
    expect(upstream.mock.calls[2]?.[1]?.headers).toMatchObject({ Authorization: authorization });
    expect(JSON.parse(String(upstream.mock.calls[3]?.[1]?.body))).toEqual({
      p_id: id,
      p_request_id: prompt.clientRequestId,
      p_content: prompt.content,
      p_create: false,
      p_response: previous.response,
      p_truncated: false,
      p_model: model,
      p_sequence: prior.sequence,
    });
    expect(config.AI.run).toHaveBeenCalledOnce();
    expect(config.AI.run).toHaveBeenCalledWith(
      model,
      expect.objectContaining({
        messages: [
          { role: 'system', content: expect.any(String) },
          { role: 'user', content: prior.content },
          { role: 'assistant', content: prior.response },
          { role: 'user', content: prompt.content },
        ],
      }),
      expect.any(Object),
    );
  });

  it('requires consent specific to the selected provider and a verified owner', async () => {
    const config = { ...env, AI: ai() };
    for (const body of [prompt, consent]) {
      respond(account);
      await failure(
        await handleHostedRequest(request(messages, 'PT', body), config),
        403,
        'WORKERS_AI_CONSENT_REQUIRED',
      );
    }
    respond(account, { ...account, id: crypto.randomUUID() }, { ...account, email_confirmed_at: null });
    await failure(await handleHostedRequest(send(withWorkers), config), 403, 'GEMINI_CONSENT_REQUIRED');
    await failure(
      await handleHostedRequest(request(messages, 'PT', withWorkers), config),
      403,
      'ACCOUNT_RESTRICTED',
    );
    await failure(
      await handleHostedRequest(request(messages, 'PT', withWorkers), config),
      403,
      'EMAIL_UNVERIFIED',
    );
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
    expect(config.AI.run).not.toHaveBeenCalled();
  });

  it('never sends a failed prompt to the other provider or persists a partial turn', async () => {
    const config = { ...env, AI: ai() };
    respond(account, prepared, reservation);
    upstream.mockResolvedValueOnce(new Response('PRIVATE', { status: 503 }));
    await failure(await handleHostedRequest(send(), config), 503, 'PROVIDER_UNAVAILABLE');
    expect(config.AI.run).not.toHaveBeenCalled();
    expect(upstream.mock.lastCall?.[0]).toBe(gemini);

    respond(account, prepared, reservation);
    config.AI.run.mockRejectedValueOnce(new Error('PRIVATE'));
    await failure(
      await handleHostedRequest(request(messages, 'PT', withWorkers), config),
      503,
      'PROVIDER_UNAVAILABLE',
    );
    expect(config.AI.run).toHaveBeenCalledOnce();
    expect(upstream.mock.lastCall?.[0]).toBe(`${rpc}/gemini_reserve`);
    expect(upstream).toHaveBeenCalledTimes(7);
  });

  it('keeps scripted guest replies free of any quota or provider calls when live trial is enabled', async () => {
    vi.useFakeTimers();
    const config = { ...env, AI: ai(), TRIAL_ENABLED: 'true' };
    const req = request('/demo/chat', 'PT', { clientRequestId: prompt.clientRequestId, content: 'Hello' });
    req.headers.delete('Authorization');
    const pending = handleHostedRequest(req, config);
    await vi.runAllTimersAsync();
    expect(await (await pending).json()).toMatchObject({ mode: 'mock' });
    expect(upstream).not.toHaveBeenCalled();
    expect(config.AI.run).not.toHaveBeenCalled();
  });
});
