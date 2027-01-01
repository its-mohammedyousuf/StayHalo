# Production readiness and deployment blockers

## Current release boundary

The checked-in app is a local web prototype. It is not a multi-user cloud service, and its JSON-file server is not a production database. Do not deploy `server.js` publicly or point it at guest data for commercial operations.

No Supabase project, Google OAuth client, SMTP provider, public domain, hosting account, GitHub remote, Play signing key, or Android SDK is configured in this repository. No values are intentionally fabricated. The `.env.example` contains only the currently supported local server and TLS settings; there is no cloud-auth integration to configure yet.

## Recommended next architecture (not implemented)

For the existing Vite client, a reasonable next evaluation is **Supabase Auth + Postgres with row-level security** for authenticated host workspaces, with a static front-end host such as Vercel. Public TV access should use an unguessable property-specific capability and a narrowly scoped server-side/database function that returns only fields intended for that TV. Calendar-token fetching should run in a protected server/edge function, not in the browser. The Supabase service-role key must never be exposed to Vite or shipped in an app.

Before deploying, implement and test:

1. Owner registration, Google/email authentication, recovery, logout, and account deletion.
2. Row-level authorization and isolated property storage for every owner.
3. Guest TV read access that cannot query another property or host workspace.
4. Protected calendar feed storage and server-side HTTPS fetch/sync.
5. Backup, restore, retention, and account-deletion behavior.
6. Migration from local JSON with an explicit user-reviewed backup/import step.
7. Privacy/terms content reviewed for the actual company, jurisdiction, hosting vendors, and data flows.
8. A public hostname, TLS, and production security testing.

A Vercel static deployment by itself would not provide the missing APIs or database. Render or another Node host would also need a replacement for the current single-host JSON storage before public multi-user use.

## External setup needed

- **Supabase:** Create the project and apply reviewed schema/RLS migrations after the cloud integration is implemented.
- **Google login:** Register an OAuth client and configure the exact callback URL in the chosen identity provider. Keep the client secret in provider settings/server environment, never in the repository.
- **Email/password recovery:** Configure a verified sender and production SMTP service, plus allowed redirect URLs.
- **Hosting/domain:** Choose the provider, provide the domain, configure environment variables and HTTPS, then test production behavior.
- **Google Play:** Provide a Play Console account, decide app IDs/tracks, and manage signing/release review only after native Android builds exist.
- **GitHub:** Connect only a confirmed repository URL; the local repository currently has no remote.

Do not paste secrets into chat. Put provider secrets into the relevant provider's secret manager or an ignored local `.env` only for local testing.
