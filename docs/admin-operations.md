# Elora Stay account administration

The cloud administrator console is at `/admin`. It is separate from the local host PIN. The console displays account-level summary fields only: host name, email, optional phone, registration date, account status, sign-in date, and property count. Guest details, Wi-Fi secrets, booking details, and calendar URLs are excluded.

## Database and administrator access

1. Apply all three migrations in `supabase/migrations/` to the intended Supabase project in filename order. The second migration adds host profiles, an inaccessible-by-default administrator registry, export/deletion audit records, and one-time export links; the third adds the owner-checked calendar stay RPC.
2. Register and confirm the intended administrator account through the Elora Stay cloud sign-up flow.
3. In the Supabase SQL editor for that project, grant administrator access to the exact confirmed account. Replace the email literal with the administrator's account email:

   ```sql
   insert into private.admin_users (user_id)
   select id
   from auth.users
   where lower(email) = lower('admin@example.com')
     and email_confirmed_at is not null
   on conflict (user_id) do nothing;
   ```

4. Verify the inserted account from the SQL editor, then open `/admin` while signed in as that user. Remove access with:

   ```sql
   delete from private.admin_users
   where user_id = (
     select id from auth.users where lower(email) = lower('admin@example.com')
   );
   ```

   Normal authenticated users cannot read this registry or execute the host-summary function. The Edge Functions verify the signed-in user and check the role in the database before using the server-only service role.

## Deploy Edge Functions

Install and authenticate the Supabase CLI locally, link only the intended project, and deploy:

```powershell
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy calendar-sync
supabase functions deploy admin-overview
supabase functions deploy admin-export
supabase functions deploy admin-export-download
supabase functions deploy account-delete
```

The `calendar-sync` function uses the caller's JWT and RLS-scoped database client; it does not use the service-role key. It validates platform export hosts, refuses redirects, limits `.ics` responses to 1 MB, and does not return feed URLs. Configure the `STAYHALO_ALLOWED_ORIGIN` Edge Function secret to the exact HTTPS app origin. Calendar refresh is host-triggered; no scheduled cloud sync is configured.

`admin-export-download` is configured with JWT verification disabled because its authorization is a random, hashed, expiring, single-use token in the URL. It returns no host data without consuming a valid link. The other functions require a valid Supabase access token; the overview and export endpoints additionally verify the database administrator role.

## Optional email delivery

Downloads work without an email provider. To enable the explicit email action, set the following as Supabase Edge Function secrets (never as `VITE_` variables, in source control, or in ChatGPT):

- `STAYHALO_ALLOWED_ORIGIN`: exact public website origin, for example `https://elora-stay.example`.
- `RESEND_API_KEY`: Resend API secret for a verified sender.
- `STAYHALO_EMAIL_FROM`: verified sender identity, for example `Elora Stay <hello@your-verified-domain.example>`.

The host account administrator must explicitly click **Email secure link** and confirm the fixed recipient `yousufpangal2@gmail.com`. Elora Stay sends a single-use link that expires in 10 minutes, not an XLSX attachment. Delivery success is reported only after Resend accepts the request and its reference is recorded. Configure and verify the provider's domain, sender, and privacy/legal authorization before enabling this action.

## Export controls and audit

The administrator export contains only host name, registered email, phone, registration date, account status, and property count. It is an XLSX workbook; string values are encoded as literal text rather than spreadsheet formulas. Direct downloads and email-link downloads create private audit records. Export generation is limited to five download/email requests per administrator in 15 minutes; the current export supports up to 10,000 accounts.

Private export and deletion audit tables are unavailable to browser roles. Export records are intended to be retained for 90 days and deletion-operation records for 30 days. The migration defines `public.purge_expired_private_records()` but does not schedule it. Before claiming automatic retention, configure and test a daily Supabase Cron job that calls this function. Do not retain operator exports longer than necessary; files downloaded to an administrator's device are outside database retention controls.

## Account deletion

The host profile includes a destructive self-service action. It requires the user to confirm the exact account email and have a recently authenticated session (15 minutes). The Edge Function validates the bearer session, records an operation audit, and then deletes the Supabase Auth account; database foreign keys cascade to its host profile, properties, guests, calendar feeds, and TV capabilities. Failed deletion is surfaced to the user and marked in the audit. Provider-level database backups have their own retention and may outlive deletion; configure those separately.

This feature does not replace a legally reviewed privacy policy, jurisdiction-specific data-subject request handling, or a tested backup/restore and retention plan.
