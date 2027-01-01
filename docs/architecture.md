# Elora Stay architecture

## Current application

The existing product is a Vite browser app plus a Node.js server for local JSON persistence, a host PIN, calendar-feed polling, and property-scoped guest views. The local server is for trusted-device testing only; it is not the public SaaS backend. A Supabase client path now supports email/password registration and login, Google OAuth, password recovery, owner-scoped property CRUD, account sign-out, and capability-based TV views when explicitly configured. The existing multiple-property editor, iCalendar parser/import, Wi-Fi QR generation, themes, guest privacy, and TV screen remain the behavior to preserve during the cloud migration.

## Production target

```text
Public marketing + host web dashboard
  ├─ Supabase Auth (email/password, recovery, Google OAuth)
  ├─ Supabase Postgres (properties, guest state, private calendar feed records)
  │    └─ RLS: authenticated rows are scoped to auth.uid()
  ├─ Supabase Edge Functions
  │    ├─ authenticated calendar fetch/sync using the caller's RLS-scoped client
  │    ├─ private administrator overview and audited XLSX export
  │    ├─ optional Resend email with a one-use expiring download link
  │    └─ recent-authenticated account deletion
  └─ Supabase Edge Function / protected worker
       ├─ fetch and validate calendar exports server-side
       └─ scheduled sync without exposing feed URLs to a guest device

Guest browser / Android TV / Tizen / webOS clients
  └─ HTTPS guest-view RPC with an unguessable property capability
       └─ SQL returns an explicit guest-safe field allowlist only

Android phone/tablet host app
  └─ authenticated API; same owner-scoped property records
```

The tenant and account-management migrations, Supabase Auth/data adapter, calendar-sync and administrator Edge Function source, and one-time local JSON migration utility are present. The cloud path requires valid `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` build settings, all migrations, deployed Edge Functions, and explicitly assigned administrator accounts. It has not been tested against a live Supabase project, and this repository has no production Supabase credentials configured.

## Tenant and guest authorization

- Every property and calendar feed has an `owner_id` referencing `auth.users`.
- RLS policies require `owner_id = auth.uid()` for every authenticated property/feed read or write.
- A composite foreign key prevents a feed from pointing to another owner's property.
- TV access uses a random 256-bit capability. Only its SHA-256 hash is stored; rotating the token revokes previous tokens for that property.
- The public `get_guest_view` RPC returns only named guest-display fields. It omits booking codes, calendar URLs, owner IDs, and arbitrary extra JSON keys.
- The capability is equivalent to a guest-screen password. Share it only with the intended TV; rotate it if exposed.
- Calendar URLs are private credentials. Their table is restricted to the owning authenticated account. The `calendar-sync` Edge Function validates allowed hosts, rejects redirects, fetches with a size/time limit using the caller's RLS-scoped session, and never returns URLs; public TV clients must never receive feed URLs. Cloud refresh is host-triggered and not scheduled.
- Administrator account summaries and export data are read only through Edge Functions after checking the private database role registry; browser users never receive the service-role key. Exported fields exclude guest/property details and secrets. Email is opt-in and uses a hashed, single-use, ten-minute link.
- Account deletion is initiated by the authenticated owner and requires recent authentication. Database cascades remove associated profile/property/feed/token records; provider backup retention is separate.

## Platform clients

| Client | Intended implementation | Current state |
|---|---|---|
| Public website/host dashboard | Existing Vite UI with optional Supabase Auth and RLS | Cloud path implemented; no production hosting or live provider test |
| Android phone/tablet | Native Capacitor shell or another maintained Android client after API/auth integration | No Android project or package |
| Android TV | Separate native TV shell or supported web runtime with D-pad focus | No TV package or emulator test |
| Samsung Tizen | Tizen TV web app consuming the guest-safe HTTPS API | No Tizen project, certificate, or WGT |
| LG webOS | webOS TV web app consuming the guest-safe HTTPS API | No webOS project, developer mode, or IPK |

The guest experience should remain a shared presentation contract, not shared host credentials or administrative routes. Each device package needs platform-specific remote input, safe-area, lifecycle, network-retry, signing, and hardware testing before compatibility can be advertised.
