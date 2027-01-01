create extension if not exists pgcrypto with schema extensions;

create table public.properties (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  legacy_id text,
  name text not null check (char_length(name) between 1 and 120),
  settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 262144),
  guest jsonb not null default '{}'::jsonb
    check (jsonb_typeof(guest) = 'object' and octet_length(guest::text) <= 16384),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, legacy_id),
  unique (id, owner_id)
);

create index properties_owner_id_idx on public.properties(owner_id);

create table public.calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  property_id uuid not null,
  legacy_id text,
  platform text not null check (platform in ('Booking.com', 'Airbnb', 'Agoda', 'Vrbo', 'Other')),
  name text not null check (char_length(name) between 1 and 80),
  url text not null check (
    char_length(url) <= 4096
    and url ~ '^https://'
    and url !~* '^https://[^/]*@'
  ),
  last_synced_at timestamptz,
  last_status text not null default 'Not synced',
  last_error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (property_id, owner_id)
    references public.properties(id, owner_id) on delete cascade,
  unique (owner_id, legacy_id)
);

create index calendar_feeds_property_owner_idx
  on public.calendar_feeds(property_id, owner_id);

create table public.tv_access_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  property_id uuid not null,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  foreign key (property_id, owner_id)
    references public.properties(id, owner_id) on delete cascade
);

alter table public.properties enable row level security;
alter table public.calendar_feeds enable row level security;
alter table public.tv_access_tokens enable row level security;

revoke all on public.properties, public.calendar_feeds, public.tv_access_tokens
  from anon, authenticated;
grant select, insert, update, delete on public.properties to authenticated;
grant select, insert, update, delete on public.calendar_feeds to authenticated;

create policy "Owners can read their properties"
  on public.properties for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "Owners can create their properties"
  on public.properties for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "Owners can update their properties"
  on public.properties for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
create policy "Owners can delete their properties"
  on public.properties for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "Owners can read their calendar feeds"
  on public.calendar_feeds for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "Owners can create feeds for their properties"
  on public.calendar_feeds for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and exists (
      select 1 from public.properties p
      where p.id = property_id and p.owner_id = (select auth.uid())
    )
  );
create policy "Owners can update their calendar feeds"
  on public.calendar_feeds for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and exists (
      select 1 from public.properties p
      where p.id = property_id and p.owner_id = (select auth.uid())
    )
  );
create policy "Owners can delete their calendar feeds"
  on public.calendar_feeds for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "Owners can inspect token metadata"
  on public.tv_access_tokens for select to authenticated
  using (owner_id = (select auth.uid()));
grant select on public.tv_access_tokens to authenticated;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger properties_set_updated_at
  before update on public.properties
  for each row execute function public.set_updated_at();
create trigger calendar_feeds_set_updated_at
  before update on public.calendar_feeds
  for each row execute function public.set_updated_at();

create or replace function public.create_tv_access_token(p_property_id uuid)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  v_owner_id uuid := auth.uid();
  v_token text;
begin
  if v_owner_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  perform 1
  from public.properties p
  where p.id = p_property_id and p.owner_id = v_owner_id
  for update;

  if not found then
    raise exception 'Property not found.' using errcode = 'P0002';
  end if;

  update public.tv_access_tokens
  set revoked_at = now()
  where property_id = p_property_id
    and owner_id = v_owner_id
    and revoked_at is null;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.tv_access_tokens(owner_id, property_id, token_hash)
  values (v_owner_id, p_property_id, extensions.digest(v_token, 'sha256'));

  return v_token;
end;
$$;

create or replace function public.get_guest_view(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, extensions
as $$
  select jsonb_build_object(
    'property', jsonb_build_object(
      'name', p.name,
      'address', coalesce(p.settings -> 'address', '""'::jsonb),
      'wifiName', coalesce(p.settings -> 'wifiName', '""'::jsonb),
      'wifiPassword', coalesce(p.settings -> 'wifiPassword', '""'::jsonb),
      'checkIn', coalesce(p.settings -> 'checkIn', '"15:00"'::jsonb),
      'checkOut', coalesce(p.settings -> 'checkOut', '"10:00"'::jsonb),
      'contact', coalesce(p.settings -> 'contact', '""'::jsonb),
      'emergency', coalesce(p.settings -> 'emergency', '""'::jsonb),
      'rules', coalesce(p.settings -> 'rules', '""'::jsonb),
      'welcomeMessage', coalesce(p.settings -> 'welcomeMessage', '""'::jsonb),
      'announcement', coalesce(p.settings -> 'announcement', '""'::jsonb),
      'qrMode', coalesce(p.settings -> 'qrMode', '"wifi"'::jsonb),
      'guestLink', coalesce(p.settings -> 'guestLink', '""'::jsonb),
      'theme', coalesce(p.settings -> 'theme', '"coast"'::jsonb),
      'showGuestName', coalesce(p.settings -> 'showGuestName', 'true'::jsonb),
      'guide', coalesce((
        select jsonb_agg(jsonb_build_object(
          'title', guide_item ->> 'title',
          'detail', guide_item ->> 'detail'
        ))
        from jsonb_array_elements(case
          when jsonb_typeof(p.settings -> 'guide') = 'array'
            then p.settings -> 'guide'
          else '[]'::jsonb
        end) as guide_item
      ), '[]'::jsonb)
    ),
    'guest', jsonb_build_object(
      'name', case
        when p.settings ->> 'showGuestName' = 'false' then ''
        else split_part(coalesce(p.guest ->> 'name', ''), ' ', 1)
      end,
      'checkInDate', coalesce(p.guest -> 'checkInDate', '""'::jsonb),
      'checkOutDate', coalesce(p.guest -> 'checkOutDate', '""'::jsonb)
    )
  )
  from public.tv_access_tokens t
  join public.properties p
    on p.id = t.property_id and p.owner_id = t.owner_id
  where p_token ~ '^[0-9a-f]{64}$'
    and t.token_hash = extensions.digest(p_token, 'sha256')
    and t.revoked_at is null
  limit 1;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.create_tv_access_token(uuid) from public, anon, authenticated;
revoke all on function public.get_guest_view(text) from public;
grant execute on function public.create_tv_access_token(uuid) to authenticated;
grant execute on function public.get_guest_view(text) to anon, authenticated;
