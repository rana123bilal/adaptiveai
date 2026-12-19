import type { ApiError, SavedTurn } from '@adaptiveai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from './app';
import { createLocalHandler } from './local/app';
import { LOCAL_SYSTEM_INSTRUCTIONS_V3 } from './local/instructions';
import { DEFAULT_GEMINI_MODEL, GeminiChatProvider, GeminiProviderError } from './providers/gemini';
import { MockChatProvider } from './providers/mock';

const origin = 'http://localhost:5173';
const api = 'http://localhost/api/v1/conversations';
const env = {
  ALLOWED_ORIGINS: origin,
  DEMO_ENABLED: 'true',
  LOCAL_GEMINI_ENABLED: 'true',
  GEMINI_API_KEY: 'synthetic-provider-key',
  SUPABASE_URL: 'https://testproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
  HISTORY_WRITE_KEY: 'ab'.repeat(32),
};
const token = 'Bearer synthetic.access.token';
const user = {
  id: crypto.randomUUID(),
  aud: 'authenticated',
  role: 'authenticated',
  is_anonymous: false,
};
const id = crypto.randomUUID();
const thread = `/${id}`;
const messages = `${thread}/messages`;
const summary = { id, title: 'Saved chat', updatedAt: '2026-04-14T18:11:23.456789+00:00' };
const input = { clientRequestId: crypto.randomUUID(), content: 'How does it work?', create: true };
const saved: SavedTurn = {
  id: input.clientRequestId,
  sequence: 1,
  content: input.content,
  response: 'A generated reply.',
  truncated: false,
};
const empty = { turn: null, history: [] };
const params = { p_id: id, p_request_id: saved.id, p_create: true, p_content: input.content };

const upstream = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  upstream.mockReset();
});

function request(path = '', method = 'GET', body?: unknown, signal: AbortSignal | null = null) {
  return new Request(api + path, {
    method,
    headers: {
      Origin: origin,
      Authorization: token,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal,
  });
}

function post(body: unknown = input, signal: AbortSignal | null = null) {
  return request(messages, 'POST', body, signal);
}

function respond(...replies: unknown[]) {
  for (const value of replies) upstream.mockResolvedValueOnce(Response.json(value));
}

function expectRpc(call: number, name: string, args: object) {
  expect(upstream).toHaveBeenNthCalledWith(call, `${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      Authorization: token,
      'Content-Type': 'application/json',
      ...(['history_prepare', 'history_append'].includes(name) && { 'x-history-key': env.HISTORY_WRITE_KEY }),
    },
    body: expect.any(String),
    signal: expect.any(AbortSignal),
    redirect: 'manual',
    cache: 'no-store',
  });
  expect(JSON.parse(String(upstream.mock.calls[call - 1]?.[1]?.body))).toEqual(args);
}

async function expectFailure(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body = (await response.json()) as ApiError;
  expect(body.error).toMatchObject({ code, requestId: response.headers.get('X-Request-Id') });
  expect(JSON.stringify(body)).not.toMatch(/PRIVATE|synthetic|sb_publishable|abababab/);
}

describe('authenticated conversation endpoints', () => {
  it.each([
    ['', 'GET', 'GET, OPTIONS'],
    [thread, 'PATCH', 'PATCH, DELETE, OPTIONS'],
    [thread, 'DELETE', 'PATCH, DELETE, OPTIONS'],
    [messages, 'GET', 'GET, POST, OPTIONS'],
    [messages, 'POST', 'GET, POST, OPTIONS'],
  ])('limits %s %s preflights and requires a verified session', async (path, method, allowed) => {
    const preflight = (headers: string) =>
      handleRequest(
        new Request(api + path, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': method,
            'Access-Control-Request-Headers': headers,
          },
        }),
        env,
      );
    const cors = await preflight(
      ['PATCH', 'POST'].includes(method) ? 'Authorization, Content-Type' : 'Authorization',
    );
    expect(cors.status).toBe(204);
    expect(cors.headers.get('Access-Control-Allow-Methods')).toBe(allowed);
    expect(cors.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect((await preflight('Authorization, X-History-Key')).status).toBe(400);
    const anonymous = new Request(api + path, { method, headers: { 'X-User-Id': user.id } });
    await expectFailure(await handleRequest(anonymous, env), 401, 'AUTH_REQUIRED');
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(new Response('PRIVATE', { status: 401 }));
    await expectFailure(await handleRequest(request(path, method), env), 401, 'AUTH_REQUIRED');
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('rejects invalid paths, wrong methods and denied origins before authentication', async () => {
    for (const path of ['/forged', `${thread}/`, `${thread}/bogus`, `${messages}/extra`])
      expect((await handleRequest(request(path), env)).status).toBe(404);
    for (const [path, method] of [
      ['', 'POST'],
      [thread, 'GET'],
      [messages, 'DELETE'],
    ])
      expect((await handleRequest(request(path, method), env)).status).toBe(405);
    const denied = post();
    denied.headers.set('Origin', 'https://example.org');
    expect((await handleRequest(denied, env)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('scopes every operation to the verified bearer, preserving the microsecond cursor', async () => {
    const list = { conversations: [summary], nextCursor: null };
    const page = { conversation: summary, turns: [saved], nextBefore: null };
    respond(user, list, user, page, user, summary, user, true);
    const cursor = new URLSearchParams({ beforeTime: summary.updatedAt, beforeId: id });
    const first = request(`?${cursor}`);
    first.headers.set('x-history-key', 'PRIVATE');
    first.headers.set('Cookie', 'PRIVATE');
    first.headers.set('apikey', 'PRIVATE');
    expect(await (await handleRequest(first, env)).json()).toEqual(list);
    expectRpc(2, 'history_list', { p_before_time: summary.updatedAt, p_before_id: id });
    expect(await (await handleRequest(request(`${messages}?before=3`), env)).json()).toEqual(page);
    expectRpc(4, 'history_messages', { p_id: id, p_before: 3 });
    const rename = request(thread, 'PATCH', { title: `  ${summary.title}  ` });
    expect(await (await handleRequest(rename, env)).json()).toEqual(summary);
    expectRpc(6, 'history_rename', { p_id: id, p_title: summary.title });
    const remove = await handleRequest(request(thread, 'DELETE'), env);
    expect(remove.status).toBe(204);
    expect(await remove.text()).toBe('');
    expectRpc(8, 'history_delete', { p_id: id });
  });

  it.each([
    '?beforeTime=invalid&beforeId=bad',
    `?beforeId=${id}`,
    '?user_id=forged',
    `${messages}?before=1&before=2`,
    `${messages}?before=-1`,
    `${messages}?before=2147483648`,
    `${messages}?before=1.5`,
  ])('rejects malformed, duplicate or unrecognized query keys %#', async (path) => {
    respond(user);
    await expectFailure(await handleRequest(request(path), env), 400, 'INVALID_REQUEST');
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('rejects client-owned history, generation settings and unsupported fields before reading storage', async () => {
    for (const invalid of [
      ...['user_id', 'role', 'assistant', 'model', 'scenario', 'history', 'systemPrompt'].map((key) =>
        post({ ...input, [key]: 'PRIVATE' }),
      ),
      request(thread, 'PATCH', { title: 'Name', user_id: 'PRIVATE' }),
      request(thread, 'DELETE', { user_id: 'PRIVATE' }),
      request(`${messages}?user_id=PRIVATE`, 'POST', input),
    ]) {
      respond(user);
      await expectFailure(await handleRequest(invalid, env), 400, 'INVALID_REQUEST');
    }
    respond(user);
    await expectFailure(await handleRequest(post('x'.repeat(16_384)), env), 413, 'BODY_TOO_LARGE');
    expect(upstream.mock.calls.every(([url]) => url === `${env.SUPABASE_URL}/auth/v1/user`)).toBe(true);
  });

  it('does not disclose foreign conversations or pass their content to the provider', async () => {
    const generate = vi.spyOn(MockChatProvider.prototype, 'generate');
    for (const action of [
      request(messages),
      request(thread, 'PATCH', { title: 'Rename' }),
      request(thread, 'DELETE'),
      post({ ...input, create: false }),
    ]) {
      action.headers.set('Authorization', 'Bearer second.user.token');
      respond({ ...user, id: crypto.randomUUID() }, { error: 'not_found', detail: 'PRIVATE' });
      await expectFailure(await handleRequest(action, env), 404, 'NOT_FOUND');
      expect(upstream.mock.lastCall?.[1]?.headers).toMatchObject({
        Authorization: 'Bearer second.user.token',
      });
    }
    expect(generate).not.toHaveBeenCalled();
  });
});

describe('saving complete exchanges', () => {
  it('selects mock on the default Worker, commits once, then replays the saved answer', async () => {
    const mock = vi
      .spyOn(MockChatProvider.prototype, 'generate')
      .mockResolvedValue({ content: saved.response });
    const gemini = vi.spyOn(GeminiChatProvider.prototype, 'generate');
    respond(user, empty, saved, user, { turn: saved, history: [] });
    const first = post({ ...input, content: `  ${input.content}` });
    first.headers.set('x-history-key', 'PRIVATE');
    const reply = await handleRequest(first, env);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual(saved);
    expect(upstream.mock.calls[0]?.[1]?.headers).toEqual({
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      Authorization: token,
    });
    expectRpc(2, 'history_prepare', params);
    expectRpc(3, 'history_append', {
      ...params,
      p_response: saved.response,
      p_model: 'adaptiveai-mock-v1',
      p_truncated: false,
      p_sequence: 0,
    });
    const replay = await handleRequest(post(), env);
    expect(await replay.json()).toEqual(saved);
    expectRpc(5, 'history_prepare', params);
    expect(upstream).toHaveBeenCalledTimes(5);
    expect(mock).toHaveBeenCalledOnce();
    expect(gemini).not.toHaveBeenCalled();
  });

  it('checks the server secret, ownership and replay result before generating anything', async () => {
    const generate = vi.spyOn(MockChatProvider.prototype, 'generate');
    for (const key of ['', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
      respond(user);
      await expectFailure(
        await handleRequest(post(), { ...env, HISTORY_WRITE_KEY: key }),
        503,
        'HISTORY_UNAVAILABLE',
      );
    }
    expect(upstream).toHaveBeenCalledTimes(4);
    for (const invalid of [
      { error: 'unavailable' },
      { turn: { ...saved, content: 'PRIVATE' }, history: [] },
      { turn: { ...saved, id: crypto.randomUUID() }, history: [] },
      { turn: null, history: [{ ...saved, user_id: 'PRIVATE' }] },
    ]) {
      respond(user, invalid);
      await expectFailure(await handleRequest(post(), env), 503, 'HISTORY_UNAVAILABLE');
    }
    respond(user, { error: 'conflict' }, user, empty);
    await expectFailure(await handleRequest(post(), env), 409, 'HISTORY_CONFLICT');
    await expectFailure(
      await handleRequest(post(), { ...env, DEMO_ENABLED: 'false' }),
      503,
      'CHAT_UNAVAILABLE',
    );
    expect(generate).not.toHaveBeenCalled();
  });

  it('drops stale generations and hides failed append responses', async () => {
    vi.spyOn(MockChatProvider.prototype, 'generate').mockResolvedValue({ content: 'PRIVATE' });
    respond(user, empty, { error: 'conflict' }, user, empty, { ...saved, id: crypto.randomUUID() });
    await expectFailure(await handleRequest(post(), env), 409, 'HISTORY_CONFLICT');
    await expectFailure(await handleRequest(post(), env), 503, 'HISTORY_UNAVAILABLE');
  });

  it('passes only the newest complete pairs within budget and checks the last sequence at commit', async () => {
    const history = Array.from({ length: 6 }, (_, index) => ({
      ...saved,
      id: crypto.randomUUID(),
      sequence: 2 * index + 1,
      content: String(index).repeat(4_000),
      response: 'A'.repeat(8_000),
    }));
    const result = { ...saved, sequence: 13, truncated: true };
    const generate = vi.spyOn(GeminiChatProvider.prototype, 'generate').mockResolvedValueOnce({
      content: saved.response,
      finishReason: 'length',
    });
    respond(user, { turn: null, history }, result);
    const reply = await createLocalHandler()(post({ ...input, create: false }), env);
    expect(await reply.json()).toEqual(result);
    expect(generate).toHaveBeenCalledWith({
      content: input.content,
      instructions: LOCAL_SYSTEM_INSTRUCTIONS_V3,
      signal: expect.any(AbortSignal),
      history: history.slice(-2).flatMap((turn) => [
        { role: 'user', content: turn.content },
        { role: 'assistant', content: turn.response },
      ]),
    });
    expectRpc(3, 'history_append', {
      ...params,
      p_create: false,
      p_response: saved.response,
      p_model: DEFAULT_GEMINI_MODEL,
      p_truncated: true,
      p_sequence: 11,
    });
  });

  it('shares the local limiter with guests and never saves failed generations', async () => {
    const local = createLocalHandler();
    const generate = vi
      .spyOn(GeminiChatProvider.prototype, 'generate')
      .mockRejectedValue(new GeminiProviderError('PROVIDER_BLOCKED'));
    for (let i = 0; i < 6; i++) {
      respond(user, empty);
      await expectFailure(await local(post(), env), 422, 'PROVIDER_BLOCKED');
    }
    const guest = new Request('http://localhost/api/v1/local/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientRequestId: input.clientRequestId, content: input.content, history: [] }),
    });
    await expectFailure(await local(guest, env), 429, 'LOCAL_RATE_LIMITED');
    expect(generate).toHaveBeenCalledTimes(6);
    expect(upstream).toHaveBeenCalledTimes(12);
  });

  it('stops before committing if the caller cancels during generation', async () => {
    const controller = new AbortController();
    vi.spyOn(MockChatProvider.prototype, 'generate').mockImplementationOnce(async () => {
      controller.abort();
      return { content: 'PRIVATE' };
    });
    respond(user, empty);
    await expectFailure(await handleRequest(post(input, controller.signal), env), 408, 'REQUEST_CANCELLED');
    expect(upstream).toHaveBeenCalledTimes(2);
  });
});

describe('storage failures', () => {
  it('masks transport errors, unexpected records and upstream response bodies', async () => {
    for (const reply of [
      new Response('PRIVATE', { status: 302, headers: { Location: 'https://example.org' } }),
      new Response('PRIVATE', { status: 500 }),
      Response.json({ conversation: { ...summary, id: crypto.randomUUID() }, turns: [], nextBefore: null }),
      Response.json({ error: 'PRIVATE' }),
      new Response('PRIVATE', {
        headers: { 'Content-Type': 'application/json', 'Content-Length': '2097153' },
      }),
    ]) {
      respond(user);
      upstream.mockResolvedValueOnce(reply);
      await expectFailure(await handleRequest(request(messages), env), 503, 'HISTORY_UNAVAILABLE');
    }
    respond(user);
    upstream.mockRejectedValueOnce(new Error('PRIVATE'));
    await expectFailure(await handleRequest(request(), env), 503, 'HISTORY_UNAVAILABLE');
    respond(user);
    upstream.mockResolvedValueOnce(new Response('PRIVATE', { status: 401 }));
    await expectFailure(await handleRequest(request(), env), 401, 'AUTH_REQUIRED');
  });

  it('aborts stalled database reads and releases the response stream', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    respond(user);
    upstream.mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
    const response = handleRequest(request(), env);
    await vi.advanceTimersByTimeAsync(5_000);
    await expectFailure(await response, 503, 'HISTORY_UNAVAILABLE');
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
