-- Reserve one provider attempt in a short transaction before contacting Gemini.
-- Keep aggregate usage independent of account deletion. The rolling window needs
-- only the last three start times, including any from just before midnight.
create table private.gemini_project_budget (
  singleton boolean primary key default true check (singleton),
  quota_day date not null default ((now() at time zone 'America/Los_Angeles')::date),
  attempts integer not null default 0 check (attempts between 0 and 50),
  recent_starts timestamptz[] not null default '{}' check (cardinality(recent_starts) <= 3)
);
insert into private.gemini_project_budget default values;

-- A request ID remains spent for the life of the account, even after an
-- upstream failure or a deleted chat. No prompts, responses or emails.
create table private.gemini_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  quota_day date not null,
  primary key (user_id, request_id)
);
create index gemini_requests_by_day on private.gemini_requests (user_id, quota_day);

alter table private.gemini_project_budget enable row level security;
alter table private.gemini_requests enable row level security;
revoke all on private.gemini_project_budget, private.gemini_requests
  from public, anon, authenticated, service_role;

create function history_internal.gemini_reserve(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.history_writer();
  budget private.gemini_project_budget%rowtype;
  started_at timestamptz;
  pacific_day date;
begin
  if actor is null or p_request_id is null then return '{"status":"unavailable"}'; end if;

  -- Serialize all checks and writes across Worker instances. Take the time
  -- after obtaining the lock so waiting across a boundary uses the new window.
  select * into budget from private.gemini_project_budget where singleton for update;
  if not found then return '{"status":"unavailable"}'; end if;
  started_at := clock_timestamp();
  pacific_day := (started_at at time zone 'America/Los_Angeles')::date;

  if exists (select 1 from private.gemini_requests where user_id = actor and request_id = p_request_id) then
    return '{"status":"duplicate"}';
  end if;
  if (select count(*) from private.gemini_requests where user_id = actor and quota_day = pacific_day) >= 5 then
    return '{"status":"user_limit"}';
  end if;
  if budget.quota_day <> pacific_day then budget.attempts := 0; end if;
  if budget.attempts >= 50 then return '{"status":"project_limit"}'; end if;

  budget.recent_starts := array(
    select stamp from unnest(budget.recent_starts) as recent(stamp)
    where stamp > started_at - interval '1 minute'
  );
  if cardinality(budget.recent_starts) >= 3 then return '{"status":"busy"}'; end if;

  insert into private.gemini_requests (user_id, request_id, quota_day)
    values (actor, p_request_id, pacific_day);
  update private.gemini_project_budget
    set quota_day = pacific_day, attempts = budget.attempts + 1,
        recent_starts = array_append(budget.recent_starts, started_at)
    where singleton;
  return '{"status":"reserved"}';
exception when foreign_key_violation then
  -- The account was removed after authentication. Neither charge commits.
  return '{"status":"unavailable"}';
end;
$$;

create function public.gemini_reserve(p_request_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select history_internal.gemini_reserve(p_request_id)
$$;

revoke all on function history_internal.gemini_reserve(uuid), public.gemini_reserve(uuid)
  from public, anon, authenticated, service_role;
grant execute on function history_internal.gemini_reserve(uuid), public.gemini_reserve(uuid)
  to authenticated;
