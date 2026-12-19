-- PostgreSQL 15+ (security_invoker views and regexp_count).
-- Only completed exchanges enter history. Supabase supplies auth.users, auth.uid()
-- and auth.jwt(). A user JWT always determines the owner, even for Worker calls.
create schema if not exists private;

-- Leave history_internal and private outside the Data API's exposed schemas.
create schema history_internal;
revoke all on schema history_internal from public, anon, authenticated, service_role;
grant usage on schema history_internal to authenticated;

-- Provision the digest separately. Without it, prepare and append both fail closed.
create table private.history_config (
  singleton boolean primary key default true check (singleton),
  key_hash bytea not null check (octet_length(key_hash) = 32)
);
alter table private.history_config enable row level security;
revoke all on private.history_config from public, anon, authenticated, service_role;

-- A late first-turn retry must not recreate a deleted chat. Keep only the two
-- identifiers until account deletion, never the request, title or messages.
create table private.deleted_conversations (
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null,
  primary key (user_id, conversation_id)
);
alter table private.deleted_conversations enable row level security;
revoke all on private.deleted_conversations from public, anon, authenticated, service_role;

-- Match the shared contract's UTF-16 limits and JavaScript whitespace set.
create function private.history_text(value text, max_units integer) returns boolean
language sql immutable set search_path = '' as $$
  select value is not null
    and char_length(value) between 1 and max_units
    and char_length(value) + regexp_count(value, '[\U00010000-\U0010ffff]') <= max_units
    and value ~ '[^\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
$$;

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (
    private.history_text(title, 120) and title !~ '[\u0001-\u001f\u007f-\u009f]'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index conversations_by_owner on public.conversations (user_id, updated_at desc, id desc);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null,
  sequence bigint not null check (sequence > 0),
  request_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (
    private.history_text(content, case when role = 'user' then 4000 else 8000 end)
  ),
  generation_status text not null default 'completed' check (generation_status = 'completed'),
  model_id text,
  truncated boolean not null default false,
  created_at timestamptz not null default now(),
  completed_at timestamptz not null default now(),
  check (
    (role = 'user' and sequence % 2 = 1 and model_id is null and not truncated)
    or (role = 'assistant' and sequence % 2 = 0 and model_id is not null)
  ),
  foreign key (conversation_id, user_id) references public.conversations(id, user_id) on delete cascade,
  unique (id, user_id),
  unique (conversation_id, sequence),
  unique (user_id, request_id, role)
);
create index messages_by_owner on public.messages (user_id, conversation_id, sequence);

alter table public.conversations enable row level security;
alter table public.messages enable row level security;
-- Anonymous Supabase sign-ins can have the authenticated database role.
create policy read_own_conversations on public.conversations for select to authenticated
  using (user_id = (select auth.uid()) and (select auth.jwt() -> 'is_anonymous') = 'false'::jsonb);
create policy read_own_messages on public.messages for select to authenticated
  using (user_id = (select auth.uid()) and (select auth.jwt() -> 'is_anonymous') = 'false'::jsonb);

-- Security invoker keeps both sides of this projection subject to message RLS.
create view public.history_turns with (security_invoker = true) as
select u.user_id, u.conversation_id, u.request_id, u.sequence,
  jsonb_build_object(
    'id', u.request_id, 'sequence', u.sequence, 'content', u.content,
    'response', a.content, 'truncated', a.truncated
  ) as turn
from public.messages u
join public.messages a using (user_id, conversation_id, request_id)
where u.role = 'user' and a.role = 'assistant' and a.sequence = u.sequence + 1;

revoke all on public.conversations, public.messages, public.history_turns
  from public, anon, authenticated, service_role;
grant select on public.conversations, public.messages, public.history_turns to authenticated;

create function public.history_list(p_before_time timestamptz default null, p_before_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  items jsonb;
  cursor_value jsonb;
begin
  if (p_before_time is null) <> (p_before_id is null) then
    return '{"error":"invalid"}';
  end if;
  select coalesce(jsonb_agg(page order by page."updatedAt" desc, page.id desc), '[]')
  into items
  from (
    select id, title, updated_at as "updatedAt" from public.conversations
    where p_before_time is null or (updated_at, id) < (p_before_time, p_before_id)
    order by updated_at desc, id desc limit 26
  ) page;

  if jsonb_array_length(items) > 25 then
    items := items - 25;
    cursor_value := (items -> -1) - 'title';
  end if;
  return jsonb_build_object('conversations', items, 'nextCursor', cursor_value);
end;
$$;

create function public.history_messages(p_id uuid, p_before integer default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  summary jsonb;
  turns jsonb;
  next_before integer;
begin
  if p_id is null or p_before <= 0 then return '{"error":"invalid"}'; end if;
  select jsonb_build_object('id', id, 'title', title, 'updatedAt', updated_at)
    into summary from public.conversations where id = p_id;
  if not found then return '{"error":"not_found"}'; end if;

  select coalesce(jsonb_agg(page.turn order by page.sequence), '[]')
  into turns
  from (
    select turn, sequence from public.history_turns
    where conversation_id = p_id and (p_before is null or sequence < p_before)
    order by sequence desc limit 21
  ) page;

  if jsonb_array_length(turns) > 20 then
    turns := turns - 0;
    next_before := turns[0]['sequence']::integer;
  end if;
  return jsonb_build_object('conversation', summary, 'turns', turns, 'nextBefore', next_before);
end;
$$;

-- Definer routines cannot rely on RLS. Check the authenticated subject explicitly.
create function private.history_owner() returns uuid
language sql stable set search_path = '' as $$
  select auth.uid() where auth.jwt() -> 'is_anonymous' = 'false'::jsonb
$$;

create function history_internal.history_rename(p_id uuid, p_title text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  summary jsonb;
begin
  p_title := btrim(p_title);
  if p_id is null or not private.history_text(p_title, 120)
      or p_title ~ '[\u0001-\u001f\u007f-\u009f]' then
    return '{"error":"invalid"}';
  end if;
  update public.conversations set title = p_title, updated_at = clock_timestamp()
    where id = p_id and user_id = private.history_owner()
    returning jsonb_build_object('id', id, 'title', title, 'updatedAt', updated_at) into summary;
  if not found then return '{"error":"not_found"}'; end if;
  return summary;
end;
$$;

create function history_internal.history_delete(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.history_owner();
begin
  -- The same lock as append spans the switch from a live row to a deleted ID.
  perform pg_advisory_xact_lock(hashtextextended(actor::text || p_id::text, 1));
  delete from public.conversations where id = p_id and user_id = actor;
  if not found then return '{"error":"not_found"}'; end if;
  insert into private.deleted_conversations (user_id, conversation_id) values (actor, p_id);
  return 'true'::jsonb;
end;
$$;

create function private.history_writer() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  supplied text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-history-key';
begin
  if supplied ~ '^[0-9a-f]{64}$' and exists (
    select 1 from private.history_config
    where key_hash = pg_catalog.sha256(pg_catalog.convert_to(supplied, 'UTF8'))
  ) then
    return private.history_owner();
  end if;
  return null;
end;
$$;

-- Both preparation and commit check the same owner, request identity and content.
create function private.history_plan(
  actor uuid, p_id uuid, p_request_id uuid, p_content text, p_create boolean
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  owner_id uuid;
  prior record;
  recent jsonb;
begin
  if actor is null then return '{"error":"unavailable"}'; end if;
  if p_id is null or p_request_id is null or p_create is null or not private.history_text(p_content, 4000) then
    return '{"error":"invalid"}';
  end if;

  if exists (select 1 from private.deleted_conversations where user_id = actor and conversation_id = p_id) then
    return '{"error":"not_found"}';
  end if;
  select user_id into owner_id from public.conversations where id = p_id;
  if (owner_id is not null and owner_id <> actor) or (owner_id is null and not p_create) then
    return '{"error":"not_found"}';
  end if;
  select conversation_id, turn into prior from public.history_turns
    where user_id = actor and request_id = p_request_id;
  if found then
    if prior.conversation_id <> p_id or prior.turn ->> 'content' <> p_content then
      return '{"error":"conflict"}';
    end if;
    return jsonb_build_object('turn', prior.turn, 'history', '[]'::jsonb);
  end if;
  if p_create and owner_id is not null then return '{"error":"conflict"}'; end if;

  select coalesce(jsonb_agg(page.turn order by page.sequence), '[]') into recent
  from (
    select turn, sequence from public.history_turns
      where user_id = actor and conversation_id = p_id
      order by sequence desc limit 6
  ) page;
  return jsonb_build_object('turn', null, 'history', recent);
end;
$$;

create function history_internal.history_prepare(p_id uuid, p_request_id uuid, p_content text, p_create boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.history_plan(private.history_writer(), p_id, p_request_id, p_content, p_create)
$$;

create function history_internal.history_append(
  p_id uuid, p_request_id uuid, p_content text, p_create boolean,
  p_response text, p_truncated boolean, p_model text, p_sequence integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.history_writer();
  plan jsonb;
  last_sequence bigint;
  next_sequence bigint;
  initial_title text;
  saved_at timestamptz;
begin
  if actor is null then return '{"error":"unavailable"}'; end if;
  if not private.history_text(p_response, 8000) or p_truncated is null
      or p_model is null or p_model not in ('adaptiveai-mock-v1', 'gemini-3.5-flash-lite')
      or p_sequence is null or p_sequence < 0 then
    return '{"error":"invalid"}';
  end if;

  -- Lock request first, then conversation, including when no live row exists.
  -- Recheck the deletion record and current sequence after acquiring both locks.
  perform pg_advisory_xact_lock(hashtextextended(actor::text || p_request_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(actor::text || p_id::text, 1));
  perform 1 from public.conversations where id = p_id and user_id = actor for update;
  if not found and not p_create then return '{"error":"not_found"}'; end if;
  plan := private.history_plan(actor, p_id, p_request_id, p_content, p_create);
  if plan ? 'error' then return plan; end if;
  if plan -> 'turn' <> 'null'::jsonb then return plan -> 'turn'; end if;

  -- Reject an answer prepared from stale context. A replay above always wins.
  last_sequence := coalesce((plan #>> '{history,-1,sequence}')::bigint, 0);
  if last_sequence <> p_sequence then return '{"error":"conflict"}'; end if;
  next_sequence := case when last_sequence = 0 then 1 else last_sequence + 2 end;
  saved_at := clock_timestamp();
  if p_create then
    initial_title := btrim(left(btrim(regexp_replace(p_content,
      '[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+', ' ', 'g')), 48));
    insert into public.conversations (id, user_id, title, created_at, updated_at)
    values (p_id, actor, coalesce(nullif(initial_title, ''), 'New conversation'), saved_at, saved_at)
    on conflict (id) do nothing;
    if not found then return '{"error":"conflict"}'; end if;
  else
    update public.conversations set updated_at = saved_at where id = p_id and user_id = actor;
    if not found then return '{"error":"not_found"}'; end if;
  end if;

  insert into public.messages
    (user_id, conversation_id, request_id, sequence, role, content, truncated, model_id, created_at, completed_at)
  values
    (actor, p_id, p_request_id, next_sequence, 'user', p_content, false, null, saved_at, saved_at),
    (actor, p_id, p_request_id, next_sequence + 1, 'assistant', p_response, p_truncated, p_model, saved_at, saved_at);
  return jsonb_build_object('id', p_request_id, 'sequence', next_sequence,
    'content', p_content, 'response', p_response, 'truncated', p_truncated);
end;
$$;

revoke all on function private.history_owner(), private.history_writer(),
  private.history_text(text, integer), private.history_plan(uuid, uuid, uuid, text, boolean)
  from public, anon, authenticated, service_role;
revoke all on function history_internal.history_rename(uuid, text), history_internal.history_delete(uuid),
  history_internal.history_prepare(uuid, uuid, text, boolean),
  history_internal.history_append(uuid, uuid, text, boolean, text, boolean, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function history_internal.history_rename(uuid, text), history_internal.history_delete(uuid),
  history_internal.history_prepare(uuid, uuid, text, boolean),
  history_internal.history_append(uuid, uuid, text, boolean, text, boolean, text, integer)
  to authenticated;

-- Only invoker functions are exposed as RPCs. The four internal operations
-- authenticate and authorize each call even if invoked directly from SQL.
create function public.history_rename(p_id uuid, p_title text)
returns jsonb language sql security invoker set search_path = '' as $$
  select history_internal.history_rename(p_id, p_title)
$$;

create function public.history_delete(p_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select history_internal.history_delete(p_id)
$$;

create function public.history_prepare(p_id uuid, p_request_id uuid, p_content text, p_create boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select history_internal.history_prepare(p_id, p_request_id, p_content, p_create)
$$;

create function public.history_append(
  p_id uuid, p_request_id uuid, p_content text, p_create boolean,
  p_response text, p_truncated boolean, p_model text, p_sequence integer
) returns jsonb language sql security invoker set search_path = '' as $$
  select history_internal.history_append(
    p_id, p_request_id, p_content, p_create, p_response, p_truncated, p_model, p_sequence
  )
$$;

revoke all on function public.history_list(timestamptz, uuid), public.history_messages(uuid, integer),
  public.history_rename(uuid, text), public.history_delete(uuid),
  public.history_prepare(uuid, uuid, text, boolean),
  public.history_append(uuid, uuid, text, boolean, text, boolean, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.history_list(timestamptz, uuid), public.history_messages(uuid, integer),
  public.history_rename(uuid, text), public.history_delete(uuid),
  public.history_prepare(uuid, uuid, text, boolean),
  public.history_append(uuid, uuid, text, boolean, text, boolean, text, integer)
  to authenticated;
