# Public website deployment preparation

The repository now includes a static marketing page, free-plan/pricing structure, clearly marked privacy and terms drafts, and `vercel.json` for Vercel static hosting. **Nothing is deployed yet.** The web app must not be made public until an owned Supabase project has the reviewed migration applied and production cloud settings are configured.

## Deploy to Vercel

1. Sign in to the Vercel account you control and import `its-mohammedyousuf/StayHalo`. Keep the repository private unless you intentionally choose to make its source public.
2. Keep the build command as `npm run build` and output directory as `dist`; `vercel.json` contains these values and the marketing, app, admin, privacy, and terms routes.
3. Before deploying, add these **Production and Preview** environment variables in the Vercel project settings:

   ```text
   VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_PROJECT_PUBLIC_ANON_KEY
   VITE_STAYHALO_CLOUD_REQUIRED=true
   ```

   Use only the public anon/publishable key in the browser. Never set or expose the Supabase service-role key. The cloud-required flag makes `/app` fail closed when Supabase configuration is missing, rather than presenting local browser storage as a hosted account. Production builds also fail closed by default if the flag is omitted; only use `false` for an intentionally local-only build.
4. Link the intended Supabase project, apply all migrations in filename order, configure Auth redirects and email delivery, and deploy the `calendar-sync`, `admin-overview`, `admin-export`, `admin-export-download`, and `account-delete` Edge Functions. See [Supabase setup](supabase-setup.md) and [admin operations](admin-operations.md).
5. Deploy a Preview URL first. Test account registration and email confirmation, sign-in and recovery, property CRUD with two separate accounts, TV link creation/rotation, guest display, calendar feed add/sync/delete, and sign-out. Verify an anonymous/other owner cannot read host data.
6. Add your custom domain in Vercel and wait for HTTPS to become active. Configure Supabase Auth's site URL and allowed redirect URLs for the exact domain and `/app` route (include a separate entry if you use both `www` and apex domains). Set the Edge Function `STAYHALO_ALLOWED_ORIGIN` secret to the app origin.
7. Configure Google OAuth callback URLs and production email delivery in Supabase and the relevant provider consoles. Keep OAuth client secrets in provider-managed settings.
8. Review the [privacy draft](../privacy.html) and [terms draft](../terms.html), replace every placeholder, and obtain jurisdiction-appropriate review. Confirm the official support contacts shown on the site.
9. Promote to Production only after those checks pass. Confirm `/` shows the marketing page, `/app` shows cloud sign-in, and property TV links continue to resolve at `/app?view=guest&token=...`.

## Current limitations

- This repository has no Vercel project, domain, DNS, Supabase production project, OAuth client, or email sender configured.
- The GitHub CI checks code/build and runs the database isolation suite against local Supabase; it does not validate production Auth providers or actual customer accounts.
- The profile, admin, export, account-deletion and cloud calendar functions have not been validated against a live Supabase project. Email requires a verified Resend sender and secrets. Retention cleanup is defined but not scheduled; cloud calendar refresh is host-triggered, not scheduled. Backup/restore drills and native Android/Tizen/webOS apps are not implemented.
- The Vercel configuration is deployment preparation, not evidence that the site is live or that Vercel is the only supported host.
