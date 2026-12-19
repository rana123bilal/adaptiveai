import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, expect, it, vi } from 'vitest';
import { handleRequest } from '../apps/api/src/app';
import hosted from '../apps/api/src/hosted';
import { DEFAULT_GEMINI_MODEL } from '../apps/api/src/providers/gemini';
import { createHistoryClient } from '../apps/web/src/features/chat/api/historyClient';

const env = {
  DEMO_ENABLED: 'true',
  SUPABASE_URL: 'https://testproject.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  HISTORY_WRITE_KEY: 'ab'.repeat(32),
};
const alice = crypto.randomUUID();
const bob = crypto.randomUUID();
const signal = new AbortController().signal;

function client(owner: string, dispatch = (request: Request) => handleRequest(request, env)) {
  return createHistoryClient((path, options) => {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer fake.${owner}.token`);
    return dispatch(new Request(`https://test.example/api/v1${path}`, { ...options, headers }));
  });
}

// Simulate Supabase's HTTP gateway while executing the actual RPCs in PostgreSQL.
function gateway(db: PGlite) {
  return async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const id = headers.get('authorization')?.split('.')[1];
    if (!id || (id !== alice && id !== bob)) return new Response(null, { status: 401 });
    const { origin, pathname } = new URL(url);
    expect(origin).toBe(env.SUPABASE_URL);
    if (pathname === '/auth/v1/user') {
      return Response.json({
        id,
        email: 'owner@example.test',
        email_confirmed_at: '2026-01-02T03:04:05Z',
        role: 'authenticated',
        aud: 'authenticated',
        is_anonymous: false,
      });
    }
    const rpc = pathname.match(/^\/rest\/v1\/rpc\/(history_[a-z]+|gemini_reserve)$/)?.[1];
    if (!rpc || typeof init.body !== 'string') throw new Error('Unexpected request');
    const params = Object.entries(JSON.parse(init.body));
    const bindings = params.map(([name], i) => {
      if (!/^p_[a-z_]+$/.test(name)) throw new Error('Unexpected parameter');
      return `${name} => $${i + 1}`;
    });
    const data = await db.transaction(async (tx) => {
      await tx.exec('set local role authenticated');
      await tx.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
        [
          JSON.stringify({ sub: id, is_anonymous: false }),
          JSON.stringify({ 'x-history-key': headers.get('x-history-key') }),
        ],
      );
      const result = await tx.query<{ value: unknown }>(
        `select public.${rpc}(${bindings.join(',')}) as value`,
        params.map(([, value]) => value),
      );
      return result.rows[0]?.value;
    });
    return Response.json(data);
  };
}

async function seed(db: PGlite) {
  await db.exec(readFileSync('supabase/tests/fixtures/auth.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/20261219000000_conversation_history.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/20261219010000_gemini_budget.sql', 'utf8'));
  await db.query('insert into auth.users(id) values ($1), ($2)', [alice, bob]);
  await db.query("insert into private.history_config(key_hash) values (sha256(convert_to($1,'UTF8')))", [
    env.HISTORY_WRITE_KEY,
  ]);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('persists and replays private chats through the Worker and PostgreSQL', async () => {
  const db = new PGlite();
  try {
    await seed(db);
    vi.stubGlobal('fetch', gateway(db));
    const owner = client(alice);
    const other = client(bob);
    const id = crypto.randomUUID();
    const input = { clientRequestId: crypto.randomUUID(), create: true, content: 'Explain the architecture' };
    const reply = await owner.send(id, input, signal);
    expect(reply.response).toContain('AdaptiveAI');
    expect(await owner.send(id, input, signal)).toEqual(reply);
    expect(await client(alice).messages(id, null, signal)).toMatchObject({ turns: [reply] });
    await owner.send(
      id,
      { clientRequestId: crypto.randomUUID(), create: false, content: 'And memory?' },
      signal,
    );
    await owner.rename(id, 'Saved example', signal);
    expect((await owner.list(null, signal)).conversations).toMatchObject([{ id, title: 'Saved example' }]);
    expect((await other.list(null, signal)).conversations).toEqual([]);
    await expect(other.messages(id, null, signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(other.rename(id, 'Foreign', signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(other.remove(id, signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(other.send(id, { ...input, create: false }, signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await owner.messages(id, null, signal)).turns).toHaveLength(2);
    await owner.remove(id, signal);
    expect((await owner.list(null, signal)).conversations).toEqual([]);
    expect((await db.query('select id from public.messages')).rows).toEqual([]);
  } finally {
    await db.close();
  }
}, 30_000);

it('charges a hosted attempt once, replays a saved reply and blocks a failed attempt from running again', async () => {
  const db = new PGlite();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-19T12:00:00Z'));
  try {
    await seed(db);
    const supabase = gateway(db);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`;
    const answer = { content: { role: 'model', parts: [{ text: 'Blue.' }] }, finishReason: 'STOP' };
    const generate = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ candidates: [answer] }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url === endpoint ? generate() : supabase(url, init),
    );
    const owner = client(alice, (request) =>
      hosted.fetch(Object.assign(request, { cf: { country: 'US' } }), {
        ...env,
        HOSTED_GEMINI_ENABLED: 'true',
        GEMINI_OWNER_ID: alice,
        GEMINI_ALLOWED_COUNTRIES: 'US',
        GEMINI_API_KEY: 'synthetic-provider-key',
      }),
    );
    const id = crypto.randomUUID();
    const input = {
      clientRequestId: crypto.randomUUID(),
      create: true,
      content: 'Pick a color.',
      acceptGemini: true as const,
    };
    const reply = await owner.send(id, input, signal);
    expect(reply.response).toBe('Blue.');
    expect(await owner.send(id, input, signal)).toEqual(reply);
    expect(generate).toHaveBeenCalledOnce();
    expect((await db.query('select attempts from private.gemini_project_budget')).rows).toEqual([
      { attempts: 1 },
    ]);

    const followUp = { ...input, clientRequestId: crypto.randomUUID(), create: false, content: 'Why?' };
    await expect(owner.send(id, followUp, signal)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await expect(owner.send(id, followUp, signal)).rejects.toMatchObject({
      code: 'GENERATION_ALREADY_ATTEMPTED',
    });
    expect(generate).toHaveBeenCalledTimes(2);
    expect((await db.query('select attempts from private.gemini_project_budget')).rows).toEqual([
      { attempts: 2 },
    ]);
    const reservations = await db.query('select user_id, request_id from private.gemini_requests');
    expect(reservations.rows).toHaveLength(2);
    expect(reservations.rows).toEqual(
      expect.arrayContaining([
        { user_id: alice, request_id: input.clientRequestId },
        { user_id: alice, request_id: followUp.clientRequestId },
      ]),
    );
    expect((await owner.messages(id, null, signal)).turns).toEqual([reply]);
    expect((await db.query("select model_id from public.messages where role = 'assistant'")).rows).toEqual([
      { model_id: DEFAULT_GEMINI_MODEL },
    ]);
  } finally {
    clock.mockRestore();
    await db.close();
  }
}, 30_000);
