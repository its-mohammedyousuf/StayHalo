# Elora Stay production readiness

## Current verified state

- The production Supabase project is configured and its three local migrations match the remote migration ledger.
- The Vercel site is deployed at `https://elorastay.vercel.app`. `/app` renders cloud sign-in. The deployed root was observed rendering the host app instead of the marketing page; `vercel.json` now uses an explicit redirect that needs deployment verification.
- The operator verified registration/email confirmation, test-property persistence after reload, guest TV link access, and link rotation/revocation from local Vite against the production Supabase project.
- Local checks pass: `npm test` (18 tests), `npm run build`, and `npm run check:edge`. CI defines a Supabase database/tenant-isolation test job; it was not run from this Windows environment.

These checks do not prove production Vercel sign-in, cross-owner isolation, or physical TV compatibility.

## Web application blockers

1. Verify the explicit Vercel root marketing redirect in the next deployment.
2. In Supabase Auth URL Configuration, set the Site URL to `https://elorastay.vercel.app` and allow `https://elorastay.vercel.app/app`, while retaining the local development redirect if still needed. Test confirmation and password recovery from Vercel.
3. Sign in on Vercel and test property CRUD, guest-view reads, and sign-out. Run tenant isolation with two controlled accounts before using customer data.
4. The schema stores one current guest per property. Reservation history, multiple future bookings, and a host booking-management workflow are not implemented.
5. Cloud calendar, admin overview/export, and account deletion require deployed Edge Functions and live authorization tests. Cloud calendar refresh is host-triggered, not scheduled.
6. Review privacy/terms, verify production email delivery, and configure backup/restore and retention operations before customer launch.

Do not deploy Edge Functions or apply additional production migrations without explicit operator confirmation. Do not expose the local JSON server publicly.

## TV and mobile gaps

- The current guest experience is a browser view in the host web bundle, with capability-based property access and 30-second refresh polling. It is not a dedicated, remote-first TV application; pairing codes, a persistent TV-device registry, and device-specific revocation are absent.
- There are no Android TV, Android host, iOS host, Tizen, or webOS packages. No physical-device tests, signing keys, or store submissions exist.
- A guest TV URL is a bearer capability. Keep it private and rotate it if exposed. A local `127.0.0.1` link only addresses the device opening it; use the deployed HTTPS origin for a network TV.

See [the product roadmap](product-roadmap.md) for the ordered delivery plan and architecture recommendations.
