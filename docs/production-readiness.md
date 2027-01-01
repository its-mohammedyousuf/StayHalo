# Production readiness and deployment blockers

## Current release boundary

The checked-in app includes a public marketing-page source, cloud-enabled host dashboard path, and deployment configuration, but it is not a live production SaaS. Its JSON-file server is not a production database. Do not deploy `server.js` publicly or point it at guest data for commercial operations.

The Supabase tenant, host-profile/admin/export and calendar-sync migrations, cloud Auth/property/profile/calendar client path, administrator console, protected Edge Function source, XLSX generator, and one-time migration utility now exist, but no Supabase project is configured and the live integration has not been tested. No Google OAuth client, Resend sender, public domain, hosting account, Play signing key, or Android SDK is configured. No values are intentionally fabricated. The `.env.example` contains blank local-server, Vite public Supabase, migration-only, and server-side email settings.

## Recommended next architecture (not implemented)

The current direction is **Supabase Auth + Postgres with row-level security** for authenticated host workspaces, with Vercel static hosting prepared for the front end. The public marketing page, free pricing structure, Vercel rewrites/headers, tenant/profile schema, capability-protected guest projection, cloud dashboard path, private admin roles, Edge Function authorization, audited XLSX/email-link export, recent-auth account deletion, cloud calendar URL sync source, and one-time local JSON migration tool are implemented in source. There is no Vercel deployment or live Supabase project yet, and no scheduled calendar worker or cleanup job. Calendar-token fetching runs in a protected Edge Function, not in the browser. The Supabase service-role key must never be exposed to Vite or shipped in an app.

Before deploying, implement and test:

1. Live-project validation of owner registration, Google/email authentication, recovery, logout, profile, deletion, admin authorization, export and row-level isolation across two independent test accounts.
2. Verify isolated property storage for every owner against the deployed RLS migration.
3. Guest TV read access that cannot query another property or host workspace. The schema includes a restricted RPC; it still needs application integration and a live-project test.
4. Live-project verification of owner-scoped calendar feed storage and server-side HTTPS fetch/sync. The source and migration exist; scheduled cloud refresh is not configured.
5. Backup/restore testing, provider backup retention, and scheduling/testing private audit cleanup.
6. Migration from local JSON with an explicit user-reviewed backup/import step.
7. Privacy/terms content reviewed for the actual company, jurisdiction, hosting vendors, and data flows.
8. A public hostname, TLS, and production security testing.

A Vercel static deployment by itself would not provide the missing APIs or database. Render or another Node host would also need a replacement for the current single-host JSON storage before public multi-user use.

## External setup needed

- **Supabase:** Create the project, apply both reviewed migrations, run the tenant-isolation SQL tests, deploy the Edge Functions, assign administrator access explicitly, and configure email auth before migrating real data. The dashboard integration and admin functions are in source but still need a live-project test.
- **Google login:** Register an OAuth client and configure the exact callback URL in the chosen identity provider. Keep the client secret in provider settings/server environment, never in the repository.
- **Email/password recovery:** Configure a verified Supabase Auth sender and production redirects. Optional administrator export email additionally needs a verified Resend sender, Edge Function secrets, and privacy review.
- **Hosting/domain:** Choose the provider, provide the domain, configure environment variables and HTTPS, then test production behavior.
- **Google Play:** Provide a Play Console account, decide app IDs/tracks, and manage signing/release review only after native Android builds exist.
- **GitHub:** Connected to the project repository at `https://github.com/its-mohammedyousuf/StayHalo`; latest local release-preparation commits were pushed to `main`.

Do not paste secrets into chat. Put provider secrets into the relevant provider's secret manager or an ignored local `.env` only for local testing.
