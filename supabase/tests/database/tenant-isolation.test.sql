begin;

select plan(10);

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
    'tenant-a@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
  ('20000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
    'tenant-b@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now());

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
insert into public.properties (id, owner_id, legacy_id, name, settings, guest)
values (
  '30000000-0000-4000-8000-000000000003',
  '10000000-0000-4000-8000-000000000001',
  'fixture-a',
  'Tenant A Home',
  '{"wifiName":"A Wi-Fi","wifiPassword":"fixture-secret","showGuestName":true,"guide":[{"title":"Cafe","detail":"Nearby","privateNote":"must not leak"}]}'::jsonb,
  '{"name":"Sam Example","checkInDate":"2027-01-02","checkOutDate":"2027-01-05","bookingCode":"private-code"}'::jsonb
);
select set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000002', true);
insert into public.properties (id, owner_id, legacy_id, name)
values (
  '40000000-0000-4000-8000-000000000004',
  '20000000-0000-4000-8000-000000000002',
  'fixture-b',
  'Tenant B Home'
);

select is(
  (select count(*)::integer from public.properties),
  1,
  'tenant B sees only its own property'
);
select is(
  (select count(*)::integer from public.properties where id = '30000000-0000-4000-8000-000000000003'),
  0,
  'tenant B cannot read tenant A property'
);

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select is(
  (select count(*)::integer from public.properties),
  1,
  'tenant A sees only its own property'
);
select throws_ok(
  $$insert into public.properties (owner_id, name)
    values ('20000000-0000-4000-8000-000000000002', 'Cross-tenant attempt')$$,
  '42501',
  null,
  'tenant A cannot create a property owned by tenant B'
);

do $$
begin
  perform set_config(
    'stayhalo.test_token_old',
    public.create_tv_access_token('30000000-0000-4000-8000-000000000003'),
    true
  );
end;
$$;

set local role anon;
select is(
  public.get_guest_view(current_setting('stayhalo.test_token_old')) -> 'property' ->> 'name',
  'Tenant A Home',
  'TV capability resolves only the authorized property'
);
select is(
  public.get_guest_view(current_setting('stayhalo.test_token_old')) -> 'guest' ->> 'name',
  'Sam',
  'TV projection reveals only the first guest name'
);
select ok(
  not (public.get_guest_view(current_setting('stayhalo.test_token_old')) -> 'guest' ? 'bookingCode')
  and not (
    public.get_guest_view(current_setting('stayhalo.test_token_old'))
      -> 'property' -> 'guide' -> 0 ? 'privateNote'
  ),
  'TV projection excludes booking codes and unapproved guide fields'
);
select is(
  public.get_guest_view('not-a-capability'),
  null::jsonb,
  'invalid public capability reveals no property data'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
begin
  perform set_config(
    'stayhalo.test_token_new',
    public.create_tv_access_token('30000000-0000-4000-8000-000000000003'),
    true
  );
end;
$$;
set local role anon;
select is(
  public.get_guest_view(current_setting('stayhalo.test_token_old')),
  null::jsonb,
  'rotating a TV capability revokes the previous link'
);
select is(
  public.get_guest_view(current_setting('stayhalo.test_token_new')) -> 'property' ->> 'name',
  'Tenant A Home',
  'new TV capability works after rotation'
);

select * from finish();
rollback;
