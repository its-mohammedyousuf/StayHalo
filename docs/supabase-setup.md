# Supabase schema and safe local-data migration

This guide configures the cloud path in the current Vite host dashboard. The production Supabase project is configured and the three migrations were applied. The operator verified sign-up, property persistence, and TV-link access/rotation from local Vite; Vercel redirects, two-account tenant isolation, Edge Functions, and calendar sync still need live validation.

## 1. Create a Supabase project

Create a project in the account you control, choose a strong database password, and keep it in the provider's password manager. Do not put a service-role key in the browser, source, `.env.example`, or chat.

## 2. Apply the migration

For a new Supabase project, apply all three migrations in `supabase/migrations/` in filename order. The Elora Stay production project already has these migrations; do not reapply or alter its schema without explicit approval. The migrations create:

- Owner-scoped properties with JSON object/size constraints.
- Owner-scoped calendar feeds, including their private export URLs.
- RLS policies and property/owner composite foreign keys.
- Hashed TV capabilities, a rotation RPC, and a guest-safe read RPC.
- An owner-checked RPC that applies calendar stays without overwriting unrelated private guest fields.
- Owner-only host profiles with full name and optional E.164 phone number.
- A private administrator registry, server-only admin summary, export/deletion audit records, and single-use expiring export link support.

Confirm the migrations complete without errors. Review RLS and the guest/calendar RPCs in the Supabase dashboard before using real guest data. No production credentials are supplied in this repository.

## 3. Configure the web app and Auth providers

For the browser app, add these values to the local ignored `.env` file:

```text
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PROJECT_PUBLIC_ANON_KEY
```

The anon/publishable key is expected to be visible in the built client; **database RLS is the security boundary**. Never use a service-role key. Configure Supabase email/password auth, email confirmation, recovery redirects, and the site's allowed redirect URLs. For Google, configure the OAuth client in Supabase and the provider console, including the exact callback URL shown by Supabase. Rebuild the app after changing Vite environment values.

The configured app requires a successful Supabase session. It does not silently fall back to the local PIN backend if cloud configuration is incomplete or unavailable. Registration collects a full name and optional validated international phone number; hosts can update these in **Account profile**. Set the Supabase Site URL to `https://elorastay.vercel.app` and allow `https://elorastay.vercel.app/app` for Vercel registration and recovery redirects. Retain `http://127.0.0.1:5173/app` while local testing is needed. The Vercel sign-in UI is reachable, but its authenticated production flow and cross-tenant isolation remain to be tested.

## 4. Prepare the local migration environment

Make a private copy of `.env.example` as `.env`, then fill in:

```text
SUPABASE_PROJECT_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_ANON_KEY=YOUR_PROJECT_PUBLIC_ANON_KEY
STAYHALO_MIGRATION_EMAIL=the-account-email-you-registered
STAYHALO_MIGRATION_PASSWORD=the-account-password
```

The one-time script needs an email/password account because it signs in through Supabase Auth and writes through the authenticated PostgREST API, where RLS applies. Configure email confirmation/recovery in Supabase first. Do not use or provide a service-role key. `.env` is ignored by Git; do not share its contents.

## 5. Review backup, then migrate

Before migration, stop the local Elora Stay server and make a separate secure backup of the ignored `data/` directory. The script also creates a timestamped backup under `data/migration-backups/`, then copies properties, guest details, supported property settings, and supported calendar feeds. It does not delete or modify the original JSON files. Re-running is idempotent using the local IDs and the authenticated owner ID.

Run:

```powershell
npm run migrate:cloud
```

The script prints only row counts and the backup folder; it does not print guest records, Wi-Fi values, passwords, booking codes, or calendar URLs. By default, repeated runs ignore existing owner/local-ID rows instead of overwriting newer cloud edits. To intentionally overwrite them from the local backup, set `STAYHALO_MIGRATION_OVERWRITE=true` in the local environment first. If a cloud write fails after the backup, retain both copies and inspect the row counts in the authenticated Supabase dashboard before retrying.

## 6. Calendar feeds, admin console, exports, deletion and retention

The `calendar-sync` Edge Function accepts authenticated add/list/sync/delete actions. It uses the caller's Supabase JWT and RLS-scoped client, validates platform export hosts, refuses redirects, caps downloaded `.ics` files at 1 MB, and never returns stored feed URLs. A successful feed with no upcoming stay leaves the currently saved guest details unchanged. Deploy it with:

```powershell
supabase functions deploy calendar-sync
```

Set `STAYHALO_ALLOWED_ORIGIN` as an Edge Function secret to the exact HTTPS origin of the app. Add supported feeds in **Calendar import** and use **Sync now** to refresh the next guest stay. Calendar fetching is not scheduled in cloud mode; hosts initiate refresh. Local JSON-server calendar polling remains a separate local-only feature.

Follow [the administrator operations guide](admin-operations.md) to explicitly grant administrator access, deploy the Edge Functions, and configure optional email delivery. The website console is `/admin`. Only the database registry grants access; a frontend flag is not an authorization boundary. Email delivery is disabled until Resend secrets are configured and requires an explicit confirmation for the fixed recipient. The XLSX export excludes guest, Wi-Fi, booking, and calendar-feed values.

Account deletion requires email confirmation and a sign-in less than 15 minutes old; deleting the Auth user cascades its profiles and property records. The migration defines 30/90-day private audit retention cleanup but does not schedule it. Configure and verify a daily Supabase Cron job before representing those periods as automatic.

## 7. Important not-yet-implemented or unverified pieces

- Registration, property persistence, and TV-token create/rotation/guest-read were tested by the operator from local Vite against the live project. Vercel authenticated operations, two-tenant RLS isolation, calendar sync, and administrator functions are not yet confirmed.
- The host app can create/rotate TV capabilities. The returned raw token is kept in host-tab session storage; save/share the generated TV URL before closing that tab. Closing the host session removes the cached raw token; a new link can be issued later.
- Google OAuth callback URLs, production email sender setup, backup retention, restore drills, deletion behavior, Edge Function authorization, and the admin export workflow need live-project validation.
- The migrations were applied to the live project, but the tenant-isolation test has not been run against two live accounts. Do not import real guest records until RLS has been verified.
