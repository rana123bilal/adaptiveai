import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  isConversationPage,
  isConversationSummary,
  isMessagePage,
  isPreparedTurn,
  isSavedTurn,
} from '@adaptiveai/shared';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, assert, beforeAll, beforeEach, expect, test } from 'vitest';

const db = new PGlite();
const owner = randomUUID();
const other = randomUUID();
const conversation = randomUUID();
const request = randomUUID();
const key = randomBytes(32).toString('hex');
const denied = { code: '42501' };
const missing = { error: 'not_found' };
const unavailable = { error: 'unavailable' };
const conflict = { error: 'conflict' };

async function signIn(user: string, historyKey?: string, anonymous = false) {
  await db.exec('set role authenticated');
  await db.query(
    "select set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)",
    [JSON.stringify({ sub: user, is_anonymous: anonymous }), JSON.stringify({ 'x-history-key': historyKey })],
  );
}

beforeAll(async () => {
  for (const file of ['tests/fixtures/auth.sql', 'migrations/20261219000000_conversation_history.sql']) {
    await db.exec(readFileSync(new URL(`../supabase/${file}`, import.meta.url), 'utf8'));
  }
}, 30_000);

beforeEach(async () => {
  await db.exec('reset role; truncate auth.users, private.history_config cascade');
  await db.query('insert into auth.users(id) values ($1), ($2)', [owner, other]);
  await db.query('insert into private.history_config(key_hash) values ($1)', [
    createHash('sha256').update(key).digest(),
  ]);
  await signIn(owner, key);
});

afterAll(() => db.close());

type Operation = 'list' | 'messages' | 'rename' | 'delete' | 'prepare' | 'append';

async function rpc(name: Operation, ...args: unknown[]) {
  const params = args.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await db.query<{ value: unknown }>(
    `select public.history_${name}(${params}) as value`,
    args,
  );
  return rows[0]?.value;
}

function append({
  id = conversation,
  requestId = request,
  content = 'Hello',
  create = true,
  response = 'Hi there',
  model = 'adaptiveai-mock-v1',
  sequence = 0,
  truncated = false,
}: {
  id?: string;
  requestId?: string;
  content?: string;
  create?: boolean;
  response?: string;
  model?: string;
  sequence?: number;
  truncated?: boolean;
} = {}) {
  return rpc('append', id, requestId, content, create, response, truncated, model, sequence);
}

test('withholds direct DML, anonymous RPC execution and private configuration access', async () => {
  assert(isSavedTurn(await append()));
  // Verify object grants independently of schema access or the absence of write policies.
  await db.exec('reset role; grant usage on schema private to authenticated; set role authenticated');
  const grants = await db.query(`
    select relname from pg_class
    where oid in ('public.messages'::regclass, 'public.conversations'::regclass,
                   'private.history_config'::regclass, 'private.deleted_conversations'::regclass)
      and (not relrowsecurity or has_table_privilege('authenticated', oid, 'INSERT, UPDATE, DELETE, TRUNCATE'))
  `);
  expect(grants.rows).toEqual([]);
  for (const statement of [
    "insert into public.messages (role) values ('assistant')",
    'insert into public.conversations default values',
    "update public.conversations set title = 'forged'",
    "update public.messages set content = 'forged'",
    'delete from public.conversations',
    'delete from public.messages',
    'select * from private.history_config',
    'select * from private.deleted_conversations',
    'select private.history_writer()',
  ]) {
    await expect(db.exec(statement)).rejects.toMatchObject(denied);
  }

  await db.exec('set role anon');
  await expect(db.exec('select * from public.messages')).rejects.toMatchObject(denied);
  await expect(db.exec('select * from public.conversations')).rejects.toMatchObject(denied);
  await expect(rpc('list')).rejects.toMatchObject(denied);
  await expect(append()).rejects.toMatchObject(denied);
  await db.exec('reset role; revoke usage on schema private from authenticated; set role anon');
});

test('exposes invoker RPCs and restricts definer privileges to the four internal operations', async () => {
  const { rows } = await db.query(`
    select proname from pg_proc
    where pronamespace in ('public'::regnamespace, 'history_internal'::regnamespace) and proname like 'history_%'
      and (prosecdef <> (pronamespace = 'history_internal'::regnamespace)
        or has_function_privilege('anon', oid, 'execute')
        or has_function_privilege('service_role', oid, 'execute')
        or not has_function_privilege('authenticated', oid, 'execute')
        or proconfig is null or not ('search_path=""' = any(proconfig)))
  `);
  expect(rows).toEqual([]);
  const internal = await db.query(`
    select proname from pg_proc where pronamespace = 'history_internal'::regnamespace
      and has_schema_privilege('authenticated', 'history_internal', 'usage')
      and not has_schema_privilege('authenticated', 'history_internal', 'create')
      and not has_schema_privilege('anon', 'history_internal', 'usage')
    order by proname
  `);
  expect(internal.rows).toEqual([
    { proname: 'history_append' },
    { proname: 'history_delete' },
    { proname: 'history_prepare' },
    { proname: 'history_rename' },
  ]);
});

test('rejects anonymous Auth sessions even under the authenticated role and with a Worker key', async () => {
  await append();
  await signIn(owner, key, true);
  expect((await db.query('select * from public.history_turns')).rows).toEqual([]);
  expect(await rpc('list')).toEqual({ conversations: [], nextCursor: null });
  expect(await rpc('messages', conversation)).toEqual(missing);
  expect(await rpc('rename', conversation, 'Changed')).toEqual(missing);
  expect(await rpc('delete', conversation)).toEqual(missing);
  expect(await append()).toEqual(unavailable);
  await db.exec("select set_config('request.jwt.claims', '{}', false)");
  expect(await append()).toEqual(unavailable);
});

test('requires a valid Worker key for prepare and append, but never for ordinary reads', async () => {
  for (const supplied of [undefined, randomBytes(32).toString('hex')]) {
    await signIn(owner, supplied);
    expect(await rpc('prepare', conversation, request, 'Hello', true)).toEqual(unavailable);
    expect(await append()).toEqual(unavailable);
    expect(await rpc('list')).toEqual({ conversations: [], nextCursor: null });
  }
  await db.exec('reset role; delete from private.history_config');
  await signIn(owner, key);
  expect(await rpc('prepare', conversation, request, 'Hello', true)).toEqual(unavailable);
  expect(await append()).toEqual(unavailable);
});

test('scopes reads, writes and idempotency to the JWT subject and enforces the composite foreign key', async () => {
  assert(isSavedTurn(await append()));
  await signIn(other, key);
  const own = randomUUID();
  assert(isSavedTurn(await append({ id: own, content: 'Private' })));
  expect((await db.query('select id from public.conversations')).rows).toEqual([{ id: own }]);
  expect((await db.query('select distinct conversation_id from public.messages')).rows).toEqual([
    { conversation_id: own },
  ]);
  expect((await db.query('select distinct conversation_id from public.history_turns')).rows).toEqual([
    { conversation_id: own },
  ]);
  expect(await rpc('messages', conversation)).toEqual(missing);
  expect(await rpc('rename', conversation, 'Foreign')).toEqual(missing);
  expect(await rpc('delete', conversation)).toEqual(missing);
  for (const create of [false, true]) {
    expect(await rpc('prepare', conversation, request, 'Hello', create)).toEqual(missing);
    expect(await append({ create })).toEqual(missing);
  }
  await db.exec('reset role');
  await expect(
    db.query('update public.messages set conversation_id = $1, sequence = sequence + 2 where user_id = $2', [
      conversation,
      other,
    ]),
  ).rejects.toMatchObject({ code: '23503' });
});

test('replays the original answer and rejects changed payloads, duplicate creates and stale context', async () => {
  expect(await rpc('prepare', conversation, request, 'Hello', true)).toEqual({ turn: null, history: [] });
  expect(await rpc('list')).toEqual({ conversations: [], nextCursor: null });
  const first = await append({ truncated: true, model: 'gemini-3.5-flash-lite' });
  assert(isSavedTurn(first));
  expect(first).toEqual({
    id: request,
    sequence: 1,
    content: 'Hello',
    response: 'Hi there',
    truncated: true,
  });
  const next = randomUUID();
  expect(await rpc('prepare', conversation, next, 'Continue', false)).toEqual({
    turn: null,
    history: [first],
  });
  expect(await append({ create: false, requestId: next, sequence: 1 })).toMatchObject({ sequence: 3 });
  const replay = await rpc('prepare', conversation, request, 'Hello', true);
  assert(isPreparedTurn(replay));
  expect(replay).toEqual({ turn: first, history: [] });
  expect(await append({ response: 'Changed' })).toEqual(first);
  expect(await append({ content: 'Changed' })).toEqual(conflict);
  expect(await append({ id: randomUUID() })).toEqual(conflict);
  expect(await append({ requestId: randomUUID() })).toEqual(conflict);
  expect(await append({ create: false, requestId: randomUUID(), sequence: 1 })).toEqual(conflict);
  expect((await db.query('select role from public.messages order by sequence')).rows).toEqual([
    { role: 'user' },
    { role: 'assistant' },
    { role: 'user' },
    { role: 'assistant' },
  ]);
});

test('enforces input bounds and derives a single-line title without splitting Unicode characters', async () => {
  const invalid = { error: 'invalid' };
  expect(await append({ content: '\n\t' })).toEqual(invalid);
  expect(await append({ content: '💡'.repeat(2001) })).toEqual(invalid);
  expect(await append({ response: 'x'.repeat(8001) })).toEqual(invalid);
  expect(await append({ model: 'unknown' })).toEqual(invalid);
  const content = `First\n  line ${'💡'.repeat(50)}`;
  assert(isSavedTurn(await append({ content })));
  const page = await rpc('messages', conversation);
  assert(isMessagePage(page));
  expect(page.conversation.title).toBe(`First line ${'💡'.repeat(37)}`);
  for (const title of [null, '   ', '\u00a0', 'Two\nlines', 'x'.repeat(121), '💡'.repeat(61)]) {
    expect(await rpc('rename', conversation, title)).toEqual(invalid);
  }
});

test('rolls back both parent and user message when the assistant insert fails', async () => {
  await db.exec(`
    reset role;
    alter table public.messages add constraint fail_assistant check (role <> 'assistant');
    set role authenticated;
  `);
  try {
    await expect(append()).rejects.toMatchObject({ code: '23514', constraint: 'fail_assistant' });
    expect((await db.query('select * from public.conversations')).rows).toEqual([]);
    expect((await db.query('select * from public.messages')).rows).toEqual([]);
  } finally {
    await db.exec('reset role; alter table public.messages drop constraint fail_assistant');
  }
});

test('paginates tied microsecond timestamps by descending ID without gaps or duplicates', async () => {
  await db.exec('reset role');
  const { rows } = await db.query<{ id: string }>(
    `
    insert into public.conversations(user_id, title, updated_at)
    select $1, 'Same time', '2026-04-02T03:04:05.123456Z' from generate_series(1,26)
    returning id
  `,
    [owner],
  );
  await signIn(owner);
  const first = await rpc('list');
  assert(isConversationPage(first) && first.nextCursor);
  expect(first.conversations).toHaveLength(25);
  expect(first.nextCursor.updatedAt).toContain('.123456');
  const second = await rpc('list', first.nextCursor.updatedAt, first.nextCursor.id);
  assert(isConversationPage(second));
  expect(second.nextCursor).toBeNull();
  expect([...first.conversations, ...second.conversations].map(({ id }) => id)).toEqual(
    rows
      .map(({ id }) => id)
      .sort()
      .reverse(),
  );
});

test('paginates complete pairs in ascending order and prepares only the latest six', async () => {
  const turns = [];
  let sequence = 0;
  for (let i = 0; i < 21; i++) {
    const turn = await append({ requestId: randomUUID(), content: String(i), create: i === 0, sequence });
    assert(isSavedTurn(turn));
    turns.push(turn);
    sequence = turn.sequence;
  }
  const last = await rpc('messages', conversation);
  assert(isMessagePage(last));
  expect(last.turns).toEqual(turns.slice(1));
  expect(last.nextBefore).toBe(3);
  const older = await rpc('messages', conversation, last.nextBefore);
  assert(isMessagePage(older));
  expect(older.turns).toEqual(turns.slice(0, 1));
  expect(older.nextBefore).toBeNull();
  const prepared = await rpc('prepare', conversation, randomUUID(), 'Continue', false);
  assert(isPreparedTurn(prepared));
  expect(prepared.history).toEqual(turns.slice(-6));
});

test('persists owner renames and cascades conversation and account deletion', async () => {
  await append();
  await signIn(other, key);
  assert(isSavedTurn(await append({ id: randomUUID() })));
  await signIn(owner);
  const renamed = await rpc('rename', conversation, '  Updated  ');
  assert(isConversationSummary(renamed));
  expect(renamed.title).toBe('Updated');
  expect(await rpc('list')).toEqual({ conversations: [renamed], nextCursor: null });
  expect(await rpc('delete', conversation)).toBe(true);
  expect(await rpc('messages', conversation)).toEqual(missing);
  expect((await db.query('select * from public.messages')).rows).toEqual([]);
  await signIn(owner, key);
  expect(await append({ create: false, requestId: randomUUID() })).toEqual(missing);
  await db.exec('reset role');
  expect((await db.query('select * from public.messages')).rows).toHaveLength(2);
  await db.query('delete from auth.users where id = $1', [other]);
  expect((await db.query('select * from public.conversations')).rows).toEqual([]);
  expect((await db.query('select * from public.messages')).rows).toEqual([]);
});

test('blocks late first-turn retries after deletion, even when the request ID changes', async () => {
  // Two requests can both finish preparation while the provider is still running.
  const delayed = randomUUID();
  for (const id of [request, delayed]) {
    expect(await rpc('prepare', conversation, id, 'Hello', true)).toEqual({ turn: null, history: [] });
  }
  assert(isSavedTurn(await append()));
  expect(await rpc('delete', conversation)).toBe(true);
  for (const id of [request, delayed, randomUUID()]) {
    expect(await rpc('prepare', conversation, id, 'Hello', true)).toEqual(missing);
    expect(await append({ requestId: id })).toEqual(missing);
  }
  expect(await rpc('list')).toEqual({ conversations: [], nextCursor: null });
  await db.exec('reset role');
  expect((await db.query('select * from public.messages')).rows).toEqual([]);
  expect((await db.query('select * from private.deleted_conversations')).rows).toEqual([
    { user_id: owner, conversation_id: conversation },
  ]);
  await db.query('delete from auth.users where id = $1', [owner]);
  expect((await db.query('select * from private.deleted_conversations')).rows).toEqual([]);
});
