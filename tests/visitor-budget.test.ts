import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

const db = new PGlite();
const migration = readFileSync('supabase/migrations/20261219020000_workers_ai.sql', 'utf8');
const model = '@cf/openai/gpt-oss-20b';
const owner = randomUUID();
const hex = () => randomBytes(32).toString('hex');
const key = hex();
const visitor = hex();
const denied = { code: '42501' };
let now: number;
let original: Awaited<ReturnType<typeof appendDefinition>>;

async function appendDefinition() {
  const { rows } = await db.query<{ source: string; grants: string; owner: string }>(`
    select pg_get_functiondef(oid) as source, proacl::text as grants, proowner::regrole::text as owner
    from pg_proc where pronamespace = 'history_internal'::regnamespace and proname = 'history_append'
  `);
  if (!rows[0]) throw new Error('Missing history append implementation');
  return rows[0];
}

async function setKey(value?: string) {
  await db.query("select set_config('request.headers', $1, false)", [
    JSON.stringify({ 'x-history-key': value }),
  ]);
}

async function reserve(hash: string | null = visitor, requestId: string | null = randomUUID()) {
  const { rows } = await db.query<{ result: unknown }>('select public.visitor_reserve($1, $2) as result', [
    hash,
    requestId,
  ]);
  return rows[0]?.result;
}

beforeAll(async () => {
  await db.exec(readFileSync('supabase/tests/fixtures/auth.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/20261219000000_conversation_history.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/20261219010000_gemini_budget.sql', 'utf8'));
  original = await appendDefinition();
  await db.exec(migration);
}, 30_000);

beforeEach(async () => {
  now = Date.parse('2026-11-01T10:00:00Z');
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  await db.exec(`
    reset role;
    set time zone 'America/Los_Angeles';
    truncate auth.users, private.history_config, private.visitor_budget, private.visitor_requests cascade;
    insert into private.visitor_budget default values;
    select set_config('request.jwt.claims', '{}', false);
  `);
  await db.query('insert into auth.users(id) values ($1)', [owner]);
  await db.query('insert into private.history_config(key_hash) values ($1)', [
    createHash('sha256').update(key).digest(),
  ]);
  await db.exec('set role anon');
  await setKey(key);
});

afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.close());

test('changes only the history model predicate and retains the owner and grants', async () => {
  await db.exec('reset role');
  expect(await appendDefinition()).toEqual({
    ...original,
    source: original.source.replace("'gemini-3.5-flash-lite')", `'gemini-3.5-flash-lite', '${model}')`),
  });
  await expect(db.exec(migration)).rejects.toThrow('Unexpected history_append model predicate');
  await db.exec('set role authenticated');
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: owner, is_anonymous: false }),
  ]);
  const append = (name: string) =>
    db.query(
      `
    select public.history_append(gen_random_uuid(), gen_random_uuid(), 'Hello', true,
      'Reply', false, $1, 0) as turn
  `,
      [name],
    );
  expect((await append('unknown')).rows).toEqual([{ turn: { error: 'invalid' } }]);
  for (const name of [model, 'gemini-3.5-flash-lite', 'adaptiveai-mock-v1']) {
    expect((await append(name)).rows).toMatchObject([{ turn: { response: 'Reply' } }]);
  }
  await setKey();
  expect((await append(model)).rows).toEqual([{ turn: { error: 'unavailable' } }]);
});

test('grants only the visitor operation to anon and leaves history and operational data private', async () => {
  const functions = await db.query(`
    select pronamespace::regnamespace::text as schema, prosecdef as definer
    from pg_proc where proname = 'visitor_reserve'
      and has_function_privilege('anon', oid, 'execute')
      and not has_function_privilege('authenticated', oid, 'execute')
      and not has_function_privilege('service_role', oid, 'execute')
      and 'search_path=""' = any(proconfig)
    order by schema
  `);
  expect(functions.rows).toEqual([
    { schema: 'public', definer: false },
    { schema: 'visitor_internal', definer: true },
  ]);
  const tables = await db.query(`
    select relname from pg_class where relnamespace = 'private'::regnamespace and relrowsecurity
      and relname in ('visitor_requests', 'visitor_budget')
      and not has_table_privilege('anon', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
      and not has_table_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
  `);
  expect(tables.rows).toHaveLength(2);
  for (const sql of [
    'select public.history_list()',
    'select public.gemini_reserve(gen_random_uuid())',
    'select * from public.messages',
    'select * from private.history_config',
    'select * from private.visitor_requests',
    'select history_internal.history_delete(gen_random_uuid())',
  ])
    await expect(db.exec(sql)).rejects.toMatchObject(denied);
  await db.exec('set role authenticated');
  await expect(reserve()).rejects.toMatchObject(denied);
});

test('requires a valid Worker key, a lowercase daily hash and a request ID without a user JWT', async () => {
  const unavailable = { status: 'unavailable' };
  await setKey();
  expect(await reserve()).toEqual(unavailable);
  await setKey(hex());
  expect(await reserve()).toEqual(unavailable);
  await setKey(key);
  for (const invalid of [null, '192.0.2.1', 'A'.repeat(64), visitor.slice(1)]) {
    expect(await reserve(invalid)).toEqual(unavailable);
  }
  expect(await reserve(visitor, null)).toEqual(unavailable);
  await db.exec('reset role; delete from private.history_config; set role anon');
  expect(await reserve()).toEqual(unavailable);
  await db.exec('reset role');
  expect((await db.query('select * from private.visitor_requests')).rows).toEqual([]);
});

test('cleans up daily identifiers at UTC midnight without resetting the rolling minute', async () => {
  now = Date.parse('2026-11-01T23:59:30Z');
  const id = randomUUID();
  expect(await reserve(visitor, id)).toEqual({ status: 'reserved' });
  expect(await reserve(visitor, id)).toEqual({ status: 'duplicate' });
  now += 10_000;
  expect(await reserve(hex(), id)).toEqual({ status: 'reserved' });
  now += 10_000;
  expect(await reserve()).toEqual({ status: 'reserved' });
  now += 10_000;
  expect(await reserve(visitor, id)).toEqual({ status: 'busy' });
  await db.exec('reset role');
  expect((await db.query('select * from private.visitor_requests')).rows).toEqual([]);
  await db.exec('set role anon');
  now += 29_999;
  expect(await reserve(visitor, id)).toEqual({ status: 'busy' });
  now += 1;
  expect(await reserve(visitor, id)).toEqual({ status: 'reserved' });
  await db.exec('reset role');
  expect((await db.query('select * from private.visitor_requests')).rows).toEqual([
    { visitor, request_id: id },
  ]);
});

test('caps visitors at five each and fifty total per UTC day independently of account usage', async () => {
  for (let i = 0; i < 10; i++) {
    const hash = hex();
    for (let attempt = 0; attempt < 5; attempt++) {
      expect(await reserve(hash)).toEqual({ status: 'reserved' });
      now += 60_000;
    }
    expect(await reserve(hash)).toEqual({ status: 'user_limit' });
  }
  expect(await reserve()).toEqual({ status: 'project_limit' });
  await db.exec('reset role');
  expect((await db.query('select * from private.visitor_requests')).rows).toHaveLength(50);
  expect((await db.query('select * from private.gemini_requests')).rows).toEqual([]);
  expect((await db.query('select attempts from private.gemini_project_budget')).rows).toEqual([
    { attempts: 0 },
  ]);
  await db.exec('set role anon');
  now = Date.parse('2026-11-01T23:59:59Z');
  expect(await reserve()).toEqual({ status: 'project_limit' });
  now += 1_000;
  expect(await reserve()).toEqual({ status: 'reserved' });
});
