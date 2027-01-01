begin;

select plan(33);

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
    'tenant-a@example.test', '', now(), '{}'::jsonb,
    '{"full_name":"Tenant A","phone_e164":"+14155552671"}'::jsonb, now(), now()),
  ('20000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
    'tenant-b@example.test', '', now(), '{}'::jsonb,
    '{"full_name":"Tenant B","phone_e164":"+12133734253"}'::jsonb, now(), now());

insert into private.admin_users (user_id)
values ('10000000-0000-4000-8000-000000000001');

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
select is(
  (select count(*)::integer from public.host_profiles),
  1,
  'tenant B sees only its own host profile'
);
select is(
  public.is_current_user_admin(),
  false,
  'ordinary host is not an administrator'
);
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
select throws_ok(
  $$select public.apply_calendar_stay(
    '30000000-0000-4000-8000-000000000003',
    'Unauthorized guest',
    '2027-01-03',
    '2027-01-05',
    'Airbnb'
  )$$,
  '42501',
  null,
  'tenant B cannot update tenant A stay through the calendar RPC'
);

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select is(
  public.is_current_user_admin(),
  true,
  'explicitly registered administrator role is recognized'
);
select is(
  (select full_name from public.host_profiles where id = auth.uid()),
  'Tenant A',
  'host profile is created from registration metadata'
);
update public.host_profiles
set phone_e164 = '+14155552672'
where id = auth.uid();
select is(
  (select phone_e164 from public.host_profiles where id = auth.uid()),
  '+14155552672',
  'host can update their own phone number'
);
select throws_ok(
  $$update public.host_profiles set phone_e164 = '9876543210' where id = auth.uid()$$,
  '23514',
  null,
  'host profile rejects phone numbers without E.164 format'
);
select ok(
  not has_schema_privilege('authenticated', 'private', 'USAGE'),
  'authenticated users cannot access private administrator tables'
);
select ok(
  not has_function_privilege('authenticated', 'public.admin_host_summary(integer,integer)', 'EXECUTE'),
  'authenticated users cannot execute the administrator host summary'
);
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
select lives_ok(
  $$select public.apply_calendar_stay(
    '30000000-0000-4000-8000-000000000003',
    'Priya Guest',
    '2027-01-03',
    '2027-01-05',
    'Airbnb'
  )$$,
  'tenant A can apply an upcoming calendar stay'
);
select is(
  (select guest ->> 'name' from public.properties where id = '30000000-0000-4000-8000-000000000003'),
  'Priya Guest',
  'calendar sync updates the property guest name'
);
select is(
  (select guest ->> 'bookingCode' from public.properties where id = '30000000-0000-4000-8000-000000000003'),
  'private-code',
  'calendar sync preserves unrelated private guest fields'
);
select is(
  (select settings ->> 'source' from public.properties where id = '30000000-0000-4000-8000-000000000003'),
  'Airbnb',
  'calendar sync records its booking source'
);
select throws_ok(
  $$select public.apply_calendar_stay(
    '30000000-0000-4000-8000-000000000003',
    'Guest',
    null,
    null,
    'Calendar'
  )$$,
  '22023',
  null,
  'calendar sync rejects empty stay dates'
);
select is(
  (select guest ->> 'name' from public.properties where id = '30000000-0000-4000-8000-000000000003'),
  'Priya Guest',
  'an empty calendar stay does not clear the existing guest'
);
select throws_ok(
  $$select public.apply_calendar_stay(
    '30000000-0000-4000-8000-000000000003',
    'Invalid dates',
    '2027-01-05',
    '2027-01-03',
    'Airbnb'
  )$$,
  '22023',
  null,
  'calendar sync rejects reversed stay dates'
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
  'Priya',
  'TV projection reveals only the first name after calendar sync'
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

set local role service_role;
select is(
  (select count(*)::integer from public.admin_host_summary(0, 500)),
  2,
  'service role can retrieve the admin-only host summary'
);
select ok(
  not has_function_privilege('authenticated', 'public.consume_admin_export_link(bytea)', 'EXECUTE'),
  'authenticated users cannot consume administrator export links'
);
select set_config(
  'stayhalo.test_email_export_id',
  public.record_admin_export(
    '10000000-0000-4000-8000-000000000001',
    'email',
    2,
    'yousufpangal2@gmail.com',
    false
  )::text,
  true
);
select lives_ok(
  $$select public.create_admin_export_link(
    current_setting('stayhalo.test_email_export_id')::uuid,
    '10000000-0000-4000-8000-000000000001',
    extensions.digest('stayhalo-once-token', 'sha256'),
    now() + interval '5 minutes'
  )$$,
  'service role can create an expiring export capability'
);
select is(
  (select count(*)::integer from public.consume_admin_export_link(
    extensions.digest('stayhalo-once-token', 'sha256')
  )),
  1,
  'a valid export capability can be consumed once'
);
select is(
  (select count(*)::integer from public.consume_admin_export_link(
    extensions.digest('stayhalo-once-token', 'sha256')
  )),
  0,
  'a consumed export capability cannot be reused'
);
select set_config(
  'stayhalo.test_expired_export_id',
  public.record_admin_export(
    '10000000-0000-4000-8000-000000000001',
    'email',
    2,
    'yousufpangal2@gmail.com',
    false
  )::text,
  true
);
select lives_ok(
  $$select public.create_admin_export_link(
    current_setting('stayhalo.test_expired_export_id')::uuid,
    '10000000-0000-4000-8000-000000000001',
    extensions.digest('stayhalo-expired-token', 'sha256'),
    now() + interval '5 minutes'
  )$$,
  'service role can create a second expiring export capability'
);
update private.admin_export_links
set expires_at = now() - interval '1 second'
where token_hash = extensions.digest('stayhalo-expired-token', 'sha256');
select is(
  (select count(*)::integer from public.consume_admin_export_link(
    extensions.digest('stayhalo-expired-token', 'sha256')
  )),
  0,
  'an expired export capability cannot be consumed'
);

select * from finish();
rollback;
