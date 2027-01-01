# Elora Stay TV access (current web version)

Elora Stay currently runs as a browser-based web app. **There is no Android TV APK or Google Play TV listing yet.** These steps describe browser access only; no TV brand has been certified.

## What you need

- A computer that can remain on with Elora Stay running.
- A TV browser or streaming device browser that supports the app's modern JavaScript, QR images, and CSS.
- The computer and TV on the same trusted private network.
- HTTPS enabled on the host server, using a certificate trusted by the TV/browser and a hostname covered by that certificate.

The server defaults to loopback-only HTTP. That is suitable for trying the host dashboard on the computer, but a TV cannot connect to the computer through `localhost`. The server refuses LAN binding without both TLS certificate and private-key paths. See the [README setup](../README.md#run-it). Never expose the local host server directly to the public internet.

## Open a property's screen

1. Start Elora Stay on the host computer with the HTTPS configuration described in the README.
2. Allow the Node.js server through the computer's private-network firewall if prompted; do not allow it on public networks.
3. In the host browser, use the HTTPS hostname from the certificate—not `localhost` or an IP address that the certificate does not cover.
4. Unlock the host workspace, add the property, and enter the details intended for guests.
5. In **Property guide → This property's TV link**, create or rotate the private link, then copy the URL.
6. On the TV, open that exact HTTPS URL in its browser and bookmark it. Use the browser's full-screen option if available.
7. Leave the host computer and server running. Host changes appear on the TV after its refresh cycle. Remote arrow keys can change slides; the slides advance automatically.

The guest page displays the Wi-Fi QR and guest information intentionally assigned to that property. The URL contains a private, random access capability; anyone who has the link and can reach the server can view those displayed details. Do not post it publicly. Rotate the link if it is exposed; the previous link stops working. Existing links created before capability-protected links were introduced must be replaced.

## Android TV and other televisions

- **Android TV / Google TV:** Use a compatible browser if the device has one. This project has no native Android TV package, launcher entry, Android TV manifest, or tested remote-control build. Do not sideload an APK from an unverified source.
- **Samsung Tizen, LG webOS, Roku, and Fire TV:** No native apps are included, and compatibility is not certified. Use a compatible browser if available, or a separately supported streaming device.
- **No compatible browser:** The current release cannot be installed directly on that TV. A future native app would need its own platform project, signing, device testing, and distribution review.

Browser availability, certificate trust, fullscreen behavior, and remote navigation vary by TV model and firmware. Test the exact TV hardware before promising compatibility to a guest or customer.
