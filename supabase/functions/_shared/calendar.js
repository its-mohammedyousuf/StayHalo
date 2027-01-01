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
          : platform === "Other" && (bookingFeed || airbnbFeed || agodaFeed || vrboFeed || otherFeed);

  if (!valid) {
    throw new Error("That URL is not a supported iCalendar export. Use the platform's HTTPS .ics export link, not its calendar page.");
  }
  return url;
}

function unfoldCalendar(text) {
  return text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
}

function readField(block, name) {
  return block.match(new RegExp(`^${name}(?:;[^:]*)?:(.*)$`, "im"))?.[1] || "";
}

function unescapeField(value) {
  return value.replace(/\\[nN]/g, " ").replace(/\\([,;\\])/g, "$1").trim();
}

function dateOnly(value) {
  const match = value.match(/(\d{4})(\d{2})(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
}

export function parseIcs(text) {
  return unfoldCalendar(text)
    .split(/BEGIN:VEVENT/i)
    .slice(1)
    .map((block) => ({
      summary: unescapeField(readField(block, "SUMMARY")),
      start: dateOnly(readField(block, "DTSTART")),
      end: dateOnly(readField(block, "DTEND")),
      status: readField(block, "STATUS").trim().toUpperCase(),
      description: unescapeField(readField(block, "DESCRIPTION"))
    }))
    .filter((event) => event.start && event.end);
}

async function readCalendarText(response) {
  const maxBytes = 1024 * 1024;
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > maxBytes) throw new Error("The calendar file exceeds the 1 MB limit.");
  if (!response.body) throw new Error("The calendar response was empty.");

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("The calendar file exceeds the 1 MB limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function fetchCalendarEvents(url, platform, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new Error("Could not reach this calendar host. Check the export URL and try again.");
  }
  if (response.status >= 300 && response.status < 400) {
    throw new Error("The calendar host redirected the request. Check the platform export URL.");
  }
  if (!response.ok) throw new Error(`The calendar host returned HTTP ${response.status}.`);

  const events = parseIcs(await readCalendarText(response));
  if (!events.length) throw new Error("No valid reservations were found in this calendar.");
  return events.map((event) => ({ ...event, platform }));
}

export function nextAvailableStay(events, today) {
  return events
    .filter((event) =>
      event.end >= today
      && event.status !== "CANCELLED"
      && !/^(?:blocked|not available|owner block)/i.test(event.summary)
    )
    .sort((first, second) => first.start.localeCompare(second.start))[0] || null;
}

export function guestNameFromSummary(summary) {
  const name = summary
    .replace(/^(reserved|reservation|booked|booking\.com|booking|airbnb)\s*[-:—]?\s*/i, "")
    .trim();
  return name && !/^(?:reserved|reservation|booked|booking|blocked|not available)$/i.test(name)
    ? name
    : "";
}

export function nextCalendarStay(events, today) {
  const staysByDates = new Map();
  for (const event of events) {
    if (event.status === "CANCELLED" || /^(?:blocked|not available|owner block)/i.test(event.summary)) continue;
    const key = `${event.start}|${event.end}`;
    const existing = staysByDates.get(key);
    if (!existing) {
      staysByDates.set(key, { ...event, platforms: [event.platform] });
      continue;
    }
    if (!existing.platforms.includes(event.platform)) existing.platforms.push(event.platform);
    if (!guestNameFromSummary(existing.summary) && guestNameFromSummary(event.summary)) {
      existing.summary = event.summary;
    }
  }

  const stay = nextAvailableStay([...staysByDates.values()], today);
  return stay
    ? {
      name: guestNameFromSummary(stay.summary) || "Guest",
      checkInDate: stay.start,
      checkOutDate: stay.end,
      source: stay.platforms.join(" + ")
    }
    : null;
}

export function applyCalendarStay(record, stay) {
  if (!stay) return false;
  const sameStay = record.guest.checkInDate === stay.checkInDate
    && record.guest.checkOutDate === stay.checkOutDate;
  record.guest.name = stay.name || (sameStay ? record.guest.name : "Guest");
  record.guest.checkInDate = stay.checkInDate;
  record.guest.checkOutDate = stay.checkOutDate;
  record.property.source = stay.source;
  return true;
}
