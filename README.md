# Elora Stay

A hospitality SaaS platform that helps Airbnb hosts, homestays, serviced apartments, vacation rentals and hotels manage guest experiences. It is inspired by the general idea of a TV welcome screen, not a copy of another app. Elora Stay has no subscription, payment integration, or platform account connection.

## What it does

- One owner workspace for multiple independent properties (including 10+ flats), each with its own guest, booking, Wi-Fi, rules, announcements, local guide, theme, and TV link.
- TV-friendly welcome, house guide, and local recommendations screens; arrows on a remote change slides, and slides rotate automatically.
- Optional property-wide guest announcements that refresh on the TV, and a privacy control to show only the first name or hide the guest name entirely.
- Four locally bundled Unsplash nature backgrounds crossfade every 30 seconds. They are preloaded, cached for offline use, and fall back to the original lake image if another image is unavailable. Sources: `photo-1470770841072-f978cf4d019e`, `photo-1441974231531-c6227db76b6e`, `photo-1464822759023-fed622ff2c3b`, and `photo-1507525428034-b723cf961d3e`, covered by the [Unsplash License](https://unsplash.com/license).
- QR codes are generated locally in the browser. Choose a Wi-Fi join QR or a guest link QR; the Wi-Fi password is not sent to a QR service.
- Multiple Booking.com, Airbnb, Agoda, and Vrbo iCalendar feeds can be attached to each property; the next upcoming, non-blocked stay fills that property's guest and date fields. A local `.ics` file remains available as a fallback.
- A small, free Node.js backend shares settings between the host's phone/computer and a TV on the same private Wi-Fi network when HTTPS is configured. Host workspace reads and changes require the host PIN; the host can explicitly lock an eight-hour local session.
- Local browser fallback and offline PWA support after the app has been opened once; all property settings can be downloaded as a JSON backup.

New installs start with blank guest, Wi-Fi, host-contact, and property-location fields rather than example personal data. The host must add real details before using a property's TV link.

## Ideas adapted from other hospitality TV products

The comparison focused on the public features in [Nowistay's TV welcome guide](https://www.nowistay.com/features/tv-welcome-screen), [Viggo's hospitality TV launcher](https://viggo.tv/solutions/smart-hotel-tv/), and [HotelSmarters' hospitality TV](https://hotelsmarters.com/products/hospitality-tv). Elora Stay applies the broadly useful ideas as an original small-host experience: a guest-first welcome, Wi-Fi QR, per-property TV links, remotely refreshed host notes, house/local guides, and one workspace to manage many flats.

Native TV launchers, casting/streaming, PMS integrations, room controls, paid room-service orders, and platform-level automatic wake behavior are intentionally not represented as working features. They need TV-vendor apps, provider APIs, or payment integrations. Elora Stay does not inspect or copy Airbnb's private backend; calendar support uses host-provided iCalendar exports.

## Run it

1. Install Node.js 20 or newer on a computer that can stay on while guests use the TV.
2. Open a terminal in this folder and run:

   ```powershell
   Copy-Item .env.example .env
   npm install
   npm start
   ```

3. Keep that computer and terminal running. Open `http://localhost:4173` on the host computer. By default the server binds only to loopback, so other devices cannot connect. The first launch creates a host PIN in `data/admin-pin.txt`; enter it using **Unlock host editing**. Use **Lock host editing** when finished. `.env` is optional and ignored by Git; edit it only for local TLS or server configuration.
4. Use the property selector to switch between flats, and **＋ Add property** to create more. Each property has separate stay details, settings, and a private TV link that can be rotated to revoke the previous link. One host PIN manages all properties; there is no per-flat account or subscription limit.
5. To connect a TV or phone on the LAN, first configure a valid TLS certificate that the target browser trusts and whose hostname matches the address the TV will use. Then start the server in the same PowerShell window:

   ```powershell
   $env:HOST = "0.0.0.0"
   $env:STAYHALO_TLS_CERT = "C:\path\to\server.crt"
   $env:STAYHALO_TLS_KEY = "C:\path\to\server.key"
   npm start
   ```

   Open the host dashboard through that certificate's HTTPS hostname, then use **Property guide → This property's TV link** to create or rotate a private link and bookmark it on the TV. The TV reloads changed guest details and announcements within 30 seconds. A self-signed certificate that the TV does not trust will not provide a secure connection. Recreate links issued before capability-protected local links were introduced.
6. Select the right property before using **Calendar import**. Add a live HTTPS iCalendar export URL or choose that listing's downloaded `.ics` file.

To stop the app, press `Ctrl+C` in the server terminal. Property data, calendar-feed URLs, the host PIN, and hashed local TV-link capabilities are in the ignored `data/` folder on that computer. Calendar URLs can contain access tokens: Elora Stay stores them separately from the guest/TV state and never returns them to the TV. Back this folder up securely; it is not encrypted. JSON settings exports deliberately do not contain feed URLs or TV-link capabilities.

### Optional Supabase cloud mode

The web client includes email/password registration and login, Google OAuth, password recovery, owner-scoped property CRUD, cloud TV links, host profile management, and explicit local-browser import. Apply both database migrations and configure Supabase as described in [Supabase setup](docs/supabase-setup.md), then set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the ignored `.env` before building. The Vite anon key is public; database RLS is mandatory. The dashboard will not silently fall back to the local PIN backend when cloud mode is configured. Live calendar URL sync is still local-server-only; cloud mode keeps that feature disabled until its protected worker exists.

The separate `/admin` console requires an administrator role assigned in Supabase SQL. Its Edge Functions provide an account-only overview and audited XLSX download. Optional email delivery requires a verified Resend sender and is an explicit action that sends a one-use, ten-minute download link to the configured product contact; no export is sent automatically. Account deletion requires a recent sign-in and email confirmation. See [administrator operations](docs/admin-operations.md). These features have not yet been validated against a live Supabase deployment.

### Public website and deployment

The static marketing page, free pricing structure, privacy/terms drafts, and Vercel deployment config are in the repository. Vercel routes are prepared for `/`, `/app`, and `/admin`. Nothing is deployed, and sign-up must not be offered publicly until a real Supabase project, production Auth redirects, and email/OAuth settings are configured. Follow [the deployment preparation guide](docs/deployment.md); the production build is configured to fail closed when `VITE_STAYHALO_CLOUD_REQUIRED=true` and cloud settings are missing. Legal pages are drafts for review, not final policies.

## TV compatibility and boundaries

This is a responsive web app, not a native app package for every TV brand. It works in modern browsers; installable PWA support depends on the TV/browser and a secure origin. TVs without a compatible browser can use a connected streaming device. Samsung Tizen, LG webOS, Roku, and Fire TV may need separate native wrappers or store submissions; this starter does not claim universal one-click installation.

See the [TV browser installation guide](docs/tv-install.md) for current connection steps and platform limitations.

The included backend is a small local server, not cloud hosting. By default it binds to `127.0.0.1` and uses HTTP only on that computer. It refuses to bind to a LAN/public interface unless both `STAYHALO_TLS_CERT` and `STAYHALO_TLS_KEY` are supplied. It stores all properties in plain JSON. Do not expose it to the public internet or use it on public Wi-Fi. The full host workspace API requires an eight-hour in-memory session unlocked with the host PIN. A guest TV URL can read only the intentionally published display fields for its own property; it cannot fetch the host's full workspace or another property's data through that endpoint. The guest API sends only the first name when name display is enabled, or no guest name when it is hidden. Guest display data (including Wi-Fi details) is public to devices that can access that property's TV URL on the local network.

The PIN/session mechanism applies only to local mode; it is not production SaaS authentication. Supabase authentication and owner-scoped cloud property storage are available in the configured web-client path, but have not been tested against a live provider project. The local backend still uses plain JSON and one host PIN. Direct local HTTPS is supported when you supply a trusted certificate and private key. A public deployment still needs managed hosting, provider configuration, backups, privacy/retention policy, and platform-specific testing. Never expose the local server to the public internet.

## Production and publishing status

This repository is not a production SaaS deployment. Do not deploy `server.js` as a public service: it uses local JSON files and one host PIN rather than per-user accounts and a managed database. A production architecture still needs a configured managed identity/database provider, production account testing, secure cloud backups, a public domain, completed legal/privacy review, and a hosting account. A static-hosting configuration alone does not make the host/TV synchronization production-ready.

Supabase tenant/profile migrations, owner-scoped RLS policies, TV-capability RPCs, authenticated cloud dashboard path, administrator Edge Function source, and opt-in local JSON migration utility are available. They are not yet a production deployment: no Supabase project is configured, and the live SQL policies/Auth flow/admin functions have not been integration-tested. Review [the architecture](docs/architecture.md), [Supabase setup/migration guide](docs/supabase-setup.md), and [administrator operations](docs/admin-operations.md) before applying the migrations. Do not migrate real guest data until you have tested the SQL policies in a separate Supabase project.

There is no Android phone or Android TV project, APK, AAB, signing setup, or Play Store listing in this repository. Java, Gradle, and Android SDK tools are required for native builds. App distribution requires the appropriate Google Play developer accounts, signing keys, application identifiers, privacy disclosures, and review/approval.

The code is maintained in [the project GitHub repository](https://github.com/its-mohammedyousuf/StayHalo). `.github/workflows/ci.yml` runs syntax checks, tests, dependency audit, and the production asset build on pushes and pull requests. Do not commit `.env`, `data/`, certificate/key files, local databases, or guest records.

See [production readiness and deployment blockers](docs/production-readiness.md) for the recommended next architecture and external setup required before public launch.

Live calendar sync retrieves only HTTPS feeds from approved iCalendar export hosts; the local server checks every 15 minutes, and the guest screen picks up changes within about 30 seconds. Airbnb's `/multicalendar/` page is not an export feed: use **Calendar → Availability → Connect calendars → Export calendar** and add the resulting `.ics` URL. A platform's direct API, PMS integration, recurring-event expansion, and Airbnb account backend are not implemented. For a different iCal provider, use the file import or add its exact hostname to the host computer's `STAYHALO_CALENDAR_HOSTS` environment variable before starting Elora Stay.
