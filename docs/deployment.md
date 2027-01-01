# Elora Stay deployment

The web app is deployed at `https://elorastay.vercel.app` and uses the configured Supabase project. All three migrations were applied. The operator tested registration, property persistence, and TV-link access/rotation from local Vite against that project; Vercel auth redirects, two-owner isolation, and Edge Functions still require validation.

## Deploy to Vercel

1. The Vercel project should import `its-mohammedyousuf/StayHalo` from its repository root. Keep the repository private unless you intentionally choose to make its source public.
2. Keep the build command as `npm run build` and output directory as `dist`; `vercel.json` contains these values. The root marketing redirect was added after the live root was observed serving the host app; verify it after redeployment.
3. Confirm these **Production and Preview** environment variables exist in the Vercel project settings:

   ```text
   VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_PROJECT_PUBLIC_ANON_KEY
   VITE_STAYHALO_CLOUD_REQUIRED=true
   ```

   Use only the public anon/publishable key in the browser. Never set or expose the Supabase service-role key. The cloud-required flag makes `/app` fail closed when Supabase configuration is missing, rather than presenting local browser storage as a hosted account. Production builds also fail closed by default if the flag is omitted; only use `false` for an intentionally local-only build.
4. In Supabase Authentication → URL Configuration, set the Site URL to `https://elorastay.vercel.app` and allow `https://elorastay.vercel.app/app`. Retain `http://127.0.0.1:5173/app` while local testing is needed. Test email confirmation and password recovery from Vercel.
5. Verify the latest Vercel deployment serves the marketing page at `/` and cloud sign-in at `/app`. Test authenticated property CRUD and guest-link behavior from Vercel; local-Vite tests do not substitute for this.
6. The schema and source for `calendar-sync`, `admin-overview`, `admin-export`, `admin-export-download`, and `account-delete` exist but are not confirmed deployed. Review their environment requirements and obtain explicit operator confirmation before deployment. Set `STAYHALO_ALLOWED_ORIGIN` as a Supabase Edge Function secret to the exact app origin, not as a Vercel variable. See [Supabase setup](supabase-setup.md) and [admin operations](admin-operations.md).
7. Configure Google OAuth callback URLs and production email only when their providers are ready. Keep OAuth client secrets in provider-managed settings.
8. Review the [privacy draft](../privacy.html) and [terms draft](../terms.html), replace placeholders, obtain jurisdiction-appropriate review, and confirm the support contacts shown on the site.
9. Do not call the service fully production-ready until tenant isolation, recovery, calendar/admin authorization, backups, and target TV devices have been tested.

## Current limitations

- The Vercel URL is active, but a custom domain is not configured. `/app` renders cloud sign-in; production authentication and database actions have not been independently tested from Vercel.
- The migration ledger is applied, but cross-account RLS has not been validated with two live accounts. CI's database suite is local-only.
- Edge Functions, Google OAuth, production email, scheduled retention cleanup, and backup/restore drills are not confirmed configured.
- Reservation history, TV pairing/device revocation, and all native TV/mobile packages remain to be implemented and tested.
