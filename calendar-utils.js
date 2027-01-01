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
