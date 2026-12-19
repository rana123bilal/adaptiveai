-- Keep the existing account checks and grants. Replace exactly one allowlist
-- predicate, aborting if its definition has changed since the history migration.
do $migration$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'history_internal.history_append(uuid,uuid,text,boolean,text,boolean,text,integer)'::regprocedure
  );
  previous constant text := $old$p_model not in ('adaptiveai-mock-v1', 'gemini-3.5-flash-lite')$old$;
  expanded constant text := $new$p_model not in ('adaptiveai-mock-v1', 'gemini-3.5-flash-lite', '@cf/openai/gpt-oss-20b')$new$;
begin
  if cardinality(string_to_array(definition, previous)) is distinct from 2 then
    raise exception 'Unexpected history_append model predicate';
  end if;
  execute replace(definition, previous, expanded);
end;
$migration$;

-- Keep visitor_internal outside the Data API. Anonymous callers still have
-- no access to the private or history_internal schemas.
create schema visitor_internal;
revoke all on schema visitor_internal from public, anon, authenticated, service_role;
grant usage on schema visitor_internal to anon;

-- One locked row coordinates the shared minute and UTC day. Only the three
-- most recent anonymous start times can carry over across a day boundary.
create table private.visitor_budget (
  singleton boolean primary key default true check (singleton),
  quota_day date not null default ((now() at time zone 'UTC')::date),
  recent_starts timestamptz[] not null default '{}' check (cardinality(recent_starts) <= 3)
);
insert into private.visitor_budget default values;

-- At most 50 pairs for the current day. The Worker supplies a daily HMAC.
create table private.visitor_requests (
  visitor text not null check (visitor ~ '^[0-9a-f]{64}$'),
  request_id uuid not null,
  primary key (visitor, request_id)
);
alter table private.visitor_budget enable row level security;
alter table private.visitor_requests enable row level security;
revoke all on private.visitor_budget, private.visitor_requests from public, anon, authenticated, service_role;

create function visitor_internal.visitor_reserve(p_visitor text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  supplied text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-history-key';
  budget private.visitor_budget%rowtype;
  started_at timestamptz;
  today date;
begin
  if p_visitor is null or p_visitor !~ '^[0-9a-f]{64}$' or p_request_id is null
      or supplied is null or supplied !~ '^[0-9a-f]{64}$' or not exists (
        select 1 from private.history_config
        where key_hash = pg_catalog.sha256(pg_catalog.convert_to(supplied, 'UTF8'))
      ) then
    return '{"status":"unavailable"}';
  end if;

  select * into budget from private.visitor_budget where singleton for update;
  if not found then return '{"status":"unavailable"}'; end if;
  started_at := clock_timestamp();
  today := (started_at at time zone 'UTC')::date;
  if budget.quota_day <> today then
    delete from private.visitor_requests;
    update private.visitor_budget set quota_day = today where singleton;
  end if;

  if exists (select 1 from private.visitor_requests where visitor = p_visitor and request_id = p_request_id) then
    return '{"status":"duplicate"}';
  end if;
  if (select count(*) from private.visitor_requests where visitor = p_visitor) >= 5 then
    return '{"status":"user_limit"}';
  end if;
  if (select count(*) from private.visitor_requests) >= 50 then return '{"status":"project_limit"}'; end if;

  budget.recent_starts := array(
    select stamp from unnest(budget.recent_starts) as recent(stamp)
    where stamp > started_at - interval '1 minute'
  );
  if cardinality(budget.recent_starts) >= 3 then return '{"status":"busy"}'; end if;

  insert into private.visitor_requests (visitor, request_id) values (p_visitor, p_request_id);
  update private.visitor_budget set recent_starts = array_append(budget.recent_starts, started_at)
    where singleton;
  return '{"status":"reserved"}';
end;
$$;

create function public.visitor_reserve(p_visitor text, p_request_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select visitor_internal.visitor_reserve(p_visitor, p_request_id)
$$;

revoke all on function visitor_internal.visitor_reserve(text, uuid), public.visitor_reserve(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function visitor_internal.visitor_reserve(text, uuid), public.visitor_reserve(text, uuid)
  to anon;
