import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

const db = new PGlite();
const owner = randomUUID();
const other = randomUUID();
const key = randomBytes(32).toString('hex');
const denied = { code: '42501' };
let now: number;

async function session(user: string, writeKey: string | null = key, anonymous = false) {
  await db.exec('set role authenticated');
  await db.query(
    "select set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)",
    [JSON.stringify({ sub: user, is_anonymous: anonymous }), JSON.stringify({ 'x-history-key': writeKey })],
  );
}

async function reserve(requestId: string | null = randomUUID()) {
  const { rows } = await db.query<{ result: unknown }>('select public.gemini_reserve($1) as result', [
    requestId,
  ]);
  return rows[0]?.result;
}

beforeAll(async () => {
  for (const file of [
    'tests/fixtures/auth.sql',
    'migrations/20261219000000_conversation_history.sql',
    'migrations/20261219010000_gemini_budget.sql',
  ]) {
    await db.exec(readFileSync(new URL(`../supabase/${file}`, import.meta.url), 'utf8'));
  }
  await db.query('insert into private.history_config(key_hash) values ($1)', [
    createHash('sha256').update(key).digest(),
  ]);
}, 30_000);

beforeEach(async () => {
  // PGlite's clock_timestamp() reads the host clock. Keep all SQL, including
  // time zone conversion, identical to the migration used by the Worker.
  now = Date.parse('2026-03-08T07:50:00Z');
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  await db.exec(`
    reset role;
    truncate auth.users, private.gemini_project_budget cascade;
    insert into private.gemini_project_budget default values;
  `);
  await db.query('insert into auth.users(id) values ($1), ($2)', [owner, other]);
  await session(owner);
});

afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.close());

test('allows only the authenticated RPC boundary and withholds private table grants', async () => {
  await db.exec('set role anon');
  await expect(reserve()).rejects.toMatchObject(denied);
  await db.exec('set role authenticated');
  const tables = await db.query(`
    select relname from pg_class where relnamespace = 'private'::regnamespace
      and relname in ('gemini_project_budget', 'gemini_requests')
      and relrowsecurity
      and not has_table_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
      and not has_table_privilege('anon', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
      and not has_table_privilege('service_role', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    order by relname
  `);
  expect(tables.rows).toEqual([{ relname: 'gemini_project_budget' }, { relname: 'gemini_requests' }]);
  const functions = await db.query(`
    select pronamespace::regnamespace::text as schema, prosecdef as definer
    from pg_proc where proname = 'gemini_reserve'
      and has_function_privilege('authenticated', oid, 'execute')
      and not has_function_privilege('anon', oid, 'execute')
      and not has_function_privilege('service_role', oid, 'execute')
      and 'search_path=""' = any(proconfig)
    order by schema
  `);
  expect(functions.rows).toEqual([
    { schema: 'history_internal', definer: true },
    { schema: 'public', definer: false },
  ]);
  await expect(db.exec('select * from private.gemini_requests')).rejects.toMatchObject(denied);
  await expect(db.exec('update private.gemini_project_budget set attempts = 0')).rejects.toMatchObject(
    denied,
  );
});

test('rejects invalid credentials, anonymous sessions, deleted users and missing budget state', async () => {
  const unavailable = { status: 'unavailable' };
  const id = randomUUID();
  expect(await reserve(null)).toEqual(unavailable);
  await session(owner, null);
  expect(await reserve(id)).toEqual(unavailable);
  await session(owner, randomBytes(32).toString('hex'));
  expect(await reserve(id)).toEqual(unavailable);
  await session(owner, key, true);
  expect(await reserve(id)).toEqual(unavailable);
  await session(randomUUID());
  expect(await reserve(id)).toEqual(unavailable);
  await db.exec('reset role');
  expect((await db.query('select attempts from private.gemini_project_budget')).rows).toEqual([
    { attempts: 0 },
  ]);
  await db.exec('delete from private.gemini_project_budget');
  await session(owner);
  expect(await reserve(id)).toEqual(unavailable);
});

test('charges failed attempts once per user and request, including after a daily reset', async () => {
  const id = randomUUID();
  expect(await reserve(id)).toEqual({ status: 'reserved' });
  // No assistant reply is committed, e.g. a provider timed out.
  expect(await reserve(id)).toEqual({ status: 'duplicate' });
  await session(other);
  expect(await reserve(id)).toEqual({ status: 'reserved' });
  await session(owner);
  now = Date.parse('2026-03-08T08:00:00Z');
  expect(await reserve(id)).toEqual({ status: 'duplicate' });
  expect(await reserve()).toEqual({ status: 'reserved' });
  await db.exec('reset role');
  expect((await db.query('select attempts from private.gemini_project_budget')).rows).toEqual([
    { attempts: 1 },
  ]);
});

test.each(['2026-03-08T08:00:00Z', '2026-03-09T07:00:00Z'])(
  'enforces five attempts per owner and resets at Pacific midnight (%s)',
  async (midnight) => {
    now = Date.parse(midnight) - 6 * 60_000;
    for (let i = 0; i < 5; i++) {
      expect(await reserve()).toEqual({ status: 'reserved' });
      now += 60_000;
    }
    const blocked = randomUUID();
    now = Date.parse(midnight) - 1;
    expect(await reserve(blocked)).toEqual({ status: 'user_limit' });
    await session(other);
    expect(await reserve()).toEqual({ status: 'reserved' });
    await session(owner);
    now += 1;
    expect(await reserve(blocked)).toEqual({ status: 'reserved' });
  },
);

test('keeps the rolling three-start limit across midnight and account deletion', async () => {
  now = Date.parse('2026-11-01T06:59:30Z');
  expect(await reserve()).toEqual({ status: 'reserved' });
  now += 10_000;
  expect(await reserve()).toEqual({ status: 'reserved' });
  now += 10_000;
  await session(other);
  expect(await reserve()).toEqual({ status: 'reserved' });
  await db.exec('reset role');
  await db.query('delete from auth.users where id = $1', [owner]);
  expect((await db.query('select user_id from private.gemini_requests')).rows).toEqual([{ user_id: other }]);
  await session(other);
  const blocked = randomUUID();
  now += 39_999;
  expect(await reserve(blocked)).toEqual({ status: 'busy' });
  now += 1;
  expect(await reserve(blocked)).toEqual({ status: 'reserved' });
  expect(await reserve()).toEqual({ status: 'busy' });
  now += 60_000;
  expect(await reserve()).toEqual({ status: 'reserved' });
  await db.exec('reset role');
  const { rows } = await db.query(`
    select attempts, cardinality(recent_starts) as retained from private.gemini_project_budget
  `);
  expect(rows).toEqual([{ attempts: 2, retained: 1 }]);
});

test('stops at 50 attempts shared by all accounts, even after deleting them', async () => {
  now = Date.parse('2026-06-01T10:00:00Z');
  for (let i = 0; i < 10; i++) {
    const id = randomUUID();
    await db.exec('reset role');
    await db.query('insert into auth.users(id) values ($1)', [id]);
    await session(id);
    for (let j = 0; j < 5; j++) {
      expect(await reserve()).toEqual({ status: 'reserved' });
      now += 60_000;
    }
    await db.exec('reset role');
    await db.query('delete from auth.users where id = $1', [id]);
  }
  expect((await db.query('select * from private.gemini_requests')).rows).toEqual([]);
  await session(owner);
  const id = randomUUID();
  expect(await reserve(id)).toEqual({ status: 'project_limit' });
  now = Date.parse('2026-06-02T06:59:59Z');
  expect(await reserve(id)).toEqual({ status: 'project_limit' });
  now += 1_000;
  expect(await reserve(id)).toEqual({ status: 'reserved' });
});

test('rolls back the request record if the shared charge fails', async () => {
  const id = randomUUID();
  await db.exec(`
    reset role;
    alter table private.gemini_project_budget add constraint fail_charge check (attempts = 0);
    set role authenticated;
  `);
  try {
    await expect(reserve(id)).rejects.toMatchObject({ code: '23514', constraint: 'fail_charge' });
  } finally {
    await db.exec('reset role; alter table private.gemini_project_budget drop constraint fail_charge');
  }
  await session(owner);
  expect(await reserve(id)).toEqual({ status: 'reserved' });
});
