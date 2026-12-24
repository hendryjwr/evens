-- Run once in the Supabase SQL editor. Safe to run again.
--
-- The app has no accounts: a group's long random id, carried in its link, is the key.
-- The table is closed to the public; evens_sync is the only way in, and it only ever
-- returns the one group whose exact id you already have.

create table if not exists public.evens_records (
  group_id   text        not null,
  id         text        not null,
  data       jsonb       not null,
  t          bigint      not null,
  rev        bigint      not null,
  updated_at timestamptz not null default now(),
  primary key (group_id, id)
);
create index if not exists evens_records_rev on public.evens_records (group_id, rev);
create sequence if not exists public.evens_rev;

alter table public.evens_records enable row level security;
revoke all on public.evens_records from public, anon, authenticated;
revoke all on sequence public.evens_rev from public, anon, authenticated;

create or replace function public.evens_sync(p_group text, p_since bigint, p_changes jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  item jsonb;
begin
  if p_group is null or p_group !~ '^[A-Za-z0-9_-]{22,64}$' then
    raise exception 'bad group id';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) > 200 then
    raise exception 'bad changes';
  end if;

  if jsonb_array_length(p_changes) > 0 then
    -- One writer per group at a time, so revisions become visible in order.
    perform pg_advisory_xact_lock(hashtextextended(p_group, 0));

    for item in select value from jsonb_array_elements(p_changes) loop
      if jsonb_typeof(item) is distinct from 'object'
         or coalesce(item->>'id', '') !~ '^[A-Za-z0-9_-]{1,64}$'
         or coalesce(item->>'t', '') !~ '^[0-9]{1,15}$'
         or length(item::text) > 8000 then
        raise exception 'bad record';
      end if;
      -- The most recent edit wins.
      insert into public.evens_records as r (group_id, id, data, t, rev)
      values (p_group, item->>'id', item, (item->>'t')::bigint, nextval('public.evens_rev'))
      on conflict (group_id, id) do update
        set data = excluded.data, t = excluded.t, rev = excluded.rev, updated_at = now()
        where excluded.t > r.t;
    end loop;

    if (select count(*) from public.evens_records where group_id = p_group) > 5000 then
      raise exception 'group is full';
    end if;
  end if;

  return (
    select jsonb_build_object(
      'rev', coalesce(max(rev), 0),
      'records', coalesce(jsonb_agg(data order by rev) filter (where rev > coalesce(p_since, 0)), '[]'::jsonb)
    )
    from public.evens_records where group_id = p_group
  );
end;
$$;

revoke all on function public.evens_sync(text, bigint, jsonb) from public;
grant execute on function public.evens_sync(text, bigint, jsonb) to anon, authenticated;

-- Photos of bills: small JPEGs as base64, one row each. Closed like the table above, and
-- reached only with the group's id and the photo's own random id.
create table if not exists public.evens_photos (
  group_id   text        not null,
  id         text        not null,
  data       text        not null,
  created_at timestamptz not null default now(),
  primary key (group_id, id)
);
alter table public.evens_photos enable row level security;
revoke all on public.evens_photos from public, anon, authenticated;

-- Adds a photo, or removes it when p_data is null.
create or replace function public.evens_photo_put(p_group text, p_id text, p_data text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_group is null or p_group !~ '^[A-Za-z0-9_-]{22,64}$' or p_id is null or p_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'bad id';
  end if;
  if p_data is null then
    delete from public.evens_photos where group_id = p_group and id = p_id;
    return;
  end if;
  -- "/9j/" is how every JPEG starts in base64.
  if length(p_data) > 700000 or p_data !~ '^/9j/[A-Za-z0-9+/]+=*$' then
    raise exception 'bad photo';
  end if;
  if not exists (select 1 from public.evens_records where group_id = p_group) then
    raise exception 'no such group';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_group, 1));
  if (select count(*) from public.evens_photos where group_id = p_group) >= 300 then
    raise exception 'too many photos';
  end if;
  insert into public.evens_photos (group_id, id, data) values (p_group, p_id, p_data)
  on conflict (group_id, id) do nothing;
end;
$$;

create or replace function public.evens_photo_get(p_group text, p_id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select data from public.evens_photos where group_id = p_group and id = p_id;
$$;

revoke all on function public.evens_photo_put(text, text, text) from public;
revoke all on function public.evens_photo_get(text, text) from public;
grant execute on function public.evens_photo_put(text, text, text) to anon, authenticated;
grant execute on function public.evens_photo_get(text, text) to anon, authenticated;
