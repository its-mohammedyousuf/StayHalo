export function validateCalendarUrl(platform, value, additionalHosts = []) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter a valid HTTPS iCalendar export URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("Calendar feeds must use HTTPS and cannot include a separate username or password.");
  }

  const hostname = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  const airbnbHosts = new Set(["airbnb.com", "www.airbnb.com", "airbnb.co.in", "www.airbnb.co.in"]);
  const bookingFeed = hostname === "ical.booking.com" && path === "/v1/export";
  const airbnbFeed = airbnbHosts.has(hostname) && /^\/calendar\/ical\/.+\.ics$/.test(path);
  const agodaFeed = ["agoda.com", "www.agoda.com", "calendar.agoda.com", "ical.agoda.com"].includes(hostname)
    && (/\.ics$/.test(path) || /\/ical(?:endar)?(?:\/|$)/.test(path));
  const vrboFeed = ["vrbo.com", "www.vrbo.com"].includes(hostname)
    && (/\.ics$/.test(path) || /\/icalendar\//.test(path));
  const otherFeed = new Set(additionalHosts.map((item) => item.trim().toLowerCase()).filter(Boolean)).has(hostname)
    && /\.ics$/.test(path);
  const valid = platform === "Booking.com" ? bookingFeed
    : platform === "Airbnb" ? airbnbFeed
      : platform === "Agoda" ? agodaFeed
        : platform === "Vrbo" ? vrboFeed
          : bookingFeed || airbnbFeed || agodaFeed || vrboFeed || otherFeed;

  if (!valid) {
    throw new Error("That URL is not a supported iCalendar export. Use the platform's HTTPS .ics export link, not its calendar page.");
  }
  return url;
}
