# Elora Stay product roadmap

## Repository and deployment audit

The repository has 61 tracked files and contains a Vite/JavaScript host and guest web app, a local Node.js/JSON server, Supabase schema/client and five Edge Function sources, CI/tests, and deployment/TV documentation. It has no native TV or host-mobile project directories.

The production Supabase project has all three migrations applied. The operator reports successful local-Vite tests against that project for email confirmation, property persistence, and guest TV-link create/read/rotation. `https://elorastay.vercel.app/app` renders cloud sign-in. The live root was observed rendering the host app instead of the marketing page; an explicit redirect to `/marketing.html` is now configured and must be verified after redeployment. These observations do not prove Vercel sign-in, cross-owner isolation, or Edge Function deployment.

Baseline validation in this checkout: `npm test` (18 passing), `npm run build`, and `npm run check:edge` pass. CI contains a local Supabase database-isolation test job; it was not run from this Windows environment.

## Existing functionality and material gaps

- The host web app supports account flows, multiple properties, one current guest/stay per property, property details, Wi-Fi QR generation, house notes, local recommendations, TV links, calendar feeds/import, profiles, and an admin-console source.
- The cloud schema stores one guest JSON object per property. Reservation history and a host workflow for multiple upcoming bookings are not implemented.
- Guest TV access uses a random property capability. Rotation revokes the prior URL, and the SQL guest projection limits exposed fields. Pairing codes, a persistent TV-device registry, and device-specific revocation are absent.
- The existing TV view is part of the host web bundle and uses 30-second refresh polling. There is no separate remote-first client or Realtime guest subscription.
- Calendar/admin/account-deletion Edge Function source exists, but deployment and live authorization checks are outstanding. Cloud calendar refresh is host-triggered.
- There are no Android TV/Google TV, Samsung Tizen, LG webOS, Android host, or iOS host packages. No hardware, emulator, signing, or store testing has occurred.

## Delivery phases and exit criteria

### 1. Complete and verify the web application

1. Verify the explicit Vercel root redirect and `/app` sign-in route.
2. Allow the production `/app` auth callback in Supabase; test registration/confirmation, sign-in, recovery, sign-out, and profile from Vercel.
3. Add reservation records and a host booking workflow while preserving the existing guest display during migration. Import calendar events into reservations instead of overwriting a single guest record.
4. Live-test property CRUD, guest-safe projection, link rotation, and RLS with two independent test owners. Use synthetic data only.
5. With operator approval, deploy and test `calendar-sync`, admin overview/export, and account deletion. Keep production migrations additive and do not apply them without explicit approval.
6. Resolve loading/error states, responsive checks, legal/support copy, production email, and backup/restore policy.

**Exit:** Vercel host flows work against Supabase, two-owner tests pass, and every advertised web feature is validated or clearly marked unavailable.

### 2. Build the shared Smart TV guest client

Create a separate TV-only bundle from the guest-safe presentation, not the host/admin bundle. Use a 16:9 large-screen layout, D-pad/remote navigation, visible focus, accessible type, QR, and offline/retry states. Add an unpaired screen, secure pairing, default welcome when no reservation is active, active-stay selection, and property-scoped device revocation.

Start with guest-safe reads and 30-second polling/retry. Evaluate Supabase Realtime only if it can deliver updates without granting a TV access to host rows or secrets. Never place a host JWT or calendar URL on a TV.

**Exit:** browser/keyboard tests and a TV-sized browser test pass; the TV surface can read only the paired property's guest-safe projection.

### 3. Android TV / Google TV

**Recommendation:** package the shared web guest client in a small native Kotlin Android shell rather than reimplementing the interface in Jetpack Compose. The shell owns first-run pairing, secure persistent device credentials, immersive display, D-pad mapping, network/lifecycle recovery, and WebView configuration; the web bundle owns presentation.

Build a debug APK and emulator test first. A physical TV, Android SDK/toolchain, signing decision, and distribution account are required for device/store validation.

### 4. Samsung Tizen

Package the same TV web bundle with a Tizen manifest and small platform adapter for remote input/lifecycle. Build and test a WGT with Samsung's SDK/emulator; a developer certificate and physical television are required for device verification.

### 5. LG webOS

Package the same TV web bundle with a webOS manifest and platform adapter for Magic Remote/lifecycle. Build and test an IPK with webOS tooling; developer mode and a physical TV are required for device verification.

### 6. Android and iOS host apps

**Recommendation:** use React Native with Expo for one shared host app and the existing Supabase Auth/database. Reuse domain validation, API adapters, and design tokens; do not create another user database. Host screens include accounts, properties, bookings, calendars, TV pairing/revocation, and notifications. Use platform-specific secure storage and OAuth deep links.

**Exit:** the same host account and property/reservation data can be managed from web and mobile; both platforms pass auth, tenant, and recovery tests.

### 7. Integration, security, and accessibility

Run automated SQL/RLS tests, two-owner application tests, token rotation/replay tests, API error/retry tests, accessibility and screen-size tests, plus emulator/device testing for each platform. Test backup/restore and account deletion. Do not advertise hardware compatibility until the named device class has been tested.

### 8. Production builds and publishing documentation

Document reproducible web/native builds, release signing, pairing/revocation, privacy/data retention, installation, and store prerequisites. Prepare store packages only after account/certificate ownership and operator approval; do not submit to stores without explicit approval.

## External prerequisites

- Supabase Auth production redirect allowlist for `https://elorastay.vercel.app/app`; production functions require explicit deployment approval and their documented secrets.
- A second controlled test account for live tenant-isolation validation.
- Android SDK/Gradle and Android TV emulator or device; Tizen SDK/certificate; webOS SDK/developer mode; iOS requires macOS/Xcode for native build/signing.
- Provider email configuration, reviewed legal/privacy content, and backup/restore policy before opening to customers.
