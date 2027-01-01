create table public.host_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 160),
  phone_e164 text check (
    phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.host_profiles (id, full_name, phone_e164, created_at)
select
  u.id,
  left(btrim(coalesce(
    nullif(u.raw_user_meta_data ->> 'full_name', ''),
    nullif(u.raw_user_meta_data ->> 'name', ''),
    ''
  )), 160),
  case
    when u.raw_user_meta_data ->> 'phone_e164' ~ '^\+[1-9][0-9]{7,14}$'
      then u.raw_user_meta_data ->> 'phone_e164'
    else null
  end,
  u.created_at
from auth.users u
on conflict (id) do nothing;

alter table public.host_profiles enable row level security;
revoke all on public.host_profiles from anon, authenticated;
grant select on public.host_profiles to authenticated;
grant update (full_name, phone_e164) on public.host_profiles to authenticated;

create policy "Hosts can read their own profile"
  on public.host_profiles for select to authenticated
  using (id = (select auth.uid()));
create policy "Hosts can update their own profile"
  on public.host_profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create trigger host_profiles_set_updated_at
  before update on public.host_profiles
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_stayhalo_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_name text;
  v_phone text;
begin
  v_name := left(btrim(coalesce(
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    nullif(new.raw_user_meta_data ->> 'name', ''),
    ''
  )), 160);
  v_phone := nullif(btrim(coalesce(
    new.raw_user_meta_data ->> 'phone_e164',
    ''
  )), '');

  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Phone number must be in E.164 format.' using errcode = '22023';
  end if;

  insert into public.host_profiles (id, full_name, phone_e164, created_at)
  values (new.id, v_name, v_phone, new.created_at)
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_stayhalo_user() from public, anon, authenticated;
create trigger on_auth_user_created_stayhalo_profile
  after insert on auth.users
  for each row execute function public.handle_new_stayhalo_user();

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table private.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now(),
  granted_by uuid references auth.users(id) on delete set null
);

create table private.admin_export_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('download', 'email', 'email_download')),
  host_count integer not null check (host_count >= 0),
  target_email text,
  succeeded boolean not null,
  provider_reference text,
  created_at timestamptz not null default now()
);

create table private.admin_export_links (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  export_id uuid not null references private.admin_export_audit(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index admin_export_links_expiry_idx
  on private.admin_export_links(expires_at);
create index admin_export_audit_created_at_idx
  on private.admin_export_audit(created_at);

create table private.account_deletion_audit (
  id uuid primary key default gen_random_uuid(),
  status text not null check (status in ('requested', 'completed', 'failed')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

revoke all on all tables in schema private from public, anon, authenticated;
grant all on all tables in schema private to service_role;

create or replace function public.is_current_user_admin()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, private
as $$
  select exists (
    select 1
    from private.admin_users a
    where a.user_id = auth.uid()
  );
$$;

revoke all on function public.is_current_user_admin() from public, anon, authenticated;
grant execute on function public.is_current_user_admin() to authenticated;

create or replace function public.admin_host_summary(p_offset integer, p_limit integer)
returns table (
  host_name text,
  email text,
  phone_e164 text,
  registration_date timestamptz,
  account_status text,
  property_count bigint,
  last_login timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if p_offset is null or p_offset < 0
    or p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'Invalid administrator summary page.' using errcode = '22023';
  end if;

  return query
  select
    coalesce(profile.full_name, ''),
    coalesce(account.email, '')::text,
    profile.phone_e164,
    account.created_at,
    case
      when account.banned_until > now() then 'suspended'
      when account.email_confirmed_at is null then 'pending_email'
      else 'active'
    end,
    count(property.id)::bigint,
    account.last_sign_in_at
  from auth.users account
  left join public.host_profiles profile on profile.id = account.id
  left join public.properties property on property.owner_id = account.id
  group by account.id, profile.full_name, profile.phone_e164
  order by account.created_at desc, account.id asc
  limit p_limit offset p_offset;
end;
$$;

revoke all on function public.admin_host_summary(integer, integer) from public, anon, authenticated;
grant execute on function public.admin_host_summary(integer, integer) to service_role;

create or replace function public.record_admin_export(
  p_actor_id uuid,
  p_action text,
  p_host_count integer,
  p_target_email text,
  p_succeeded boolean,
  p_provider_reference text default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
declare
  v_id uuid;
begin
  if p_actor_id is null
    or p_host_count is null
    or p_action not in ('download', 'email', 'email_download')
    or p_host_count < 0
    or p_succeeded is null then
    raise exception 'Invalid export audit record.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text, 0));

  if p_action in ('download', 'email') and (
    select count(*) from private.admin_export_audit
    where actor_id = p_actor_id
      and action in ('download', 'email')
      and created_at > now() - interval '15 minutes'
  ) >= 5 then
    raise exception 'Export rate limit exceeded.' using errcode = '22023';
  end if;

  insert into private.admin_export_audit (
    actor_id, action, host_count, target_email, succeeded, provider_reference
  ) values (
    p_actor_id, p_action, p_host_count, nullif(p_target_email, ''),
    p_succeeded, nullif(p_provider_reference, '')
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.record_admin_export(uuid, text, integer, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.record_admin_export(uuid, text, integer, text, boolean, text)
  to service_role;

create or replace function public.complete_admin_export(
  p_export_id uuid,
  p_succeeded boolean,
  p_provider_reference text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
begin
  if p_succeeded is null then
    raise exception 'Export result is required.' using errcode = '22023';
  end if;

  update private.admin_export_audit
  set succeeded = p_succeeded,
      provider_reference = nullif(p_provider_reference, '')
  where id = p_export_id
    and action = 'email'
    and succeeded = false;

  if not found then
    raise exception 'Export audit record not found.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.complete_admin_export(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_admin_export(uuid, boolean, text)
  to service_role;

create or replace function public.create_admin_export_link(
  p_export_id uuid,
  p_actor_id uuid,
  p_token_hash bytea,
  p_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
begin
  if octet_length(p_token_hash) <> 32
    or p_actor_id is null
    or p_export_id is null
    or p_expires_at <= now()
    or p_expires_at > now() + interval '10 minutes' then
    raise exception 'Invalid export link parameters.' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from private.admin_export_audit audit
    where audit.id = p_export_id
      and audit.actor_id = p_actor_id
      and audit.action = 'email'
      and audit.succeeded = false
  ) then
    raise exception 'Email export audit record not found.' using errcode = 'P0002';
  end if;

  insert into private.admin_export_links (token_hash, export_id, actor_id, expires_at)
  values (p_token_hash, p_export_id, p_actor_id, p_expires_at);
end;
$$;

revoke all on function public.create_admin_export_link(uuid, uuid, bytea, timestamptz)
  from public, anon, authenticated;
grant execute on function public.create_admin_export_link(uuid, uuid, bytea, timestamptz)
  to service_role;

create or replace function public.consume_admin_export_link(p_token_hash bytea)
returns table (export_id uuid, actor_id uuid)
language sql
security definer
set search_path = pg_catalog, private
as $$
  update private.admin_export_links link
  set used_at = now()
  where link.token_hash = p_token_hash
    and link.expires_at > now()
    and link.used_at is null
    and link.revoked_at is null
  returning link.export_id, link.actor_id;
$$;

revoke all on function public.consume_admin_export_link(bytea)
  from public, anon, authenticated;
grant execute on function public.consume_admin_export_link(bytea) to service_role;

create or replace function public.revoke_admin_export_link(p_export_id uuid)
returns void
language sql
security definer
set search_path = pg_catalog, private
as $$
  update private.admin_export_links
  set revoked_at = now()
  where export_id = p_export_id and used_at is null and revoked_at is null;
$$;

revoke all on function public.revoke_admin_export_link(uuid)
  from public, anon, authenticated;
grant execute on function public.revoke_admin_export_link(uuid) to service_role;

create or replace function public.create_account_deletion_audit()
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
declare
  v_id uuid;
begin
  insert into private.account_deletion_audit(status)
  values ('requested')
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.create_account_deletion_audit()
  from public, anon, authenticated;
grant execute on function public.create_account_deletion_audit() to service_role;

create or replace function public.finish_account_deletion_audit(
  p_audit_id uuid,
  p_succeeded boolean
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
begin
  update private.account_deletion_audit
  set status = case when p_succeeded then 'completed' else 'failed' end,
      completed_at = now()
  where id = p_audit_id and status = 'requested';
end;
$$;

revoke all on function public.finish_account_deletion_audit(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.finish_account_deletion_audit(uuid, boolean)
  to service_role;

create or replace function public.purge_expired_private_records()
returns void
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
begin
  delete from private.admin_export_links where expires_at < now() - interval '1 day';
  delete from private.admin_export_audit where created_at < now() - interval '90 days';
  delete from private.account_deletion_audit where created_at < now() - interval '30 days';
end;
$$;

revoke all on function public.purge_expired_private_records()
  from public, anon, authenticated;
grant execute on function public.purge_expired_private_records() to service_role;
