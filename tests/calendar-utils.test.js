import test from "node:test";
import assert from "node:assert/strict";
import { guestNameFromSummary, nextAvailableStay, parseIcs } from "../calendar-utils.js";
import { validateCalendarUrl } from "../calendar-url.js";

test("parses unfolded calendar events and escaped summaries", () => {
  const events = parseIcs([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20270108",
    "DTEND;VALUE=DATE:20270111",
    "SUMMARY:Reserved - Ana\\, Maria",
    "DESCRIPTION:A quiet\\nweekend",
    "END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n"));

  assert.equal(events.length, 1);
  assert.equal(events[0].start, "2027-01-08");
  assert.equal(events[0].end, "2027-01-11");
  assert.equal(guestNameFromSummary(events[0].summary), "Ana, Maria");
});

test("selects the next non-blocked, non-cancelled stay", () => {
  const events = parseIcs([
    "BEGIN:VEVENT",
    "DTSTART:20270101",
    "DTEND:20270102",
    "SUMMARY:Not available",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART:20270103",
    "DTEND:20270105",
    "SUMMARY:Reserved - Old booking",
    "STATUS:CANCELLED",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART:20270109",
    "DTEND:20270112",
    "SUMMARY:Reserved",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART:20270106",
    "DTEND:20270108",
    "SUMMARY:Reserved - Mei",
    "END:VEVENT"
  ].join("\n"));

  assert.equal(nextAvailableStay(events, "2027-01-04").summary, "Reserved - Mei");
  assert.equal(nextAvailableStay(events, "2027-01-13"), null);
});

test("accepts platform iCal exports but rejects calendar pages and unsafe hosts", () => {
  const booking = validateCalendarUrl("Booking.com", "https://ical.booking.com/v1/export");
  const airbnb = validateCalendarUrl("Airbnb", "https://www.airbnb.co.in/calendar/ical/123456.ics?s=example-token");

  assert.equal(booking.hostname, "ical.booking.com");
  assert.equal(airbnb.pathname, "/calendar/ical/123456.ics");
  assert.throws(
    () => validateCalendarUrl("Airbnb", "https://www.airbnb.co.in/multicalendar/123456"),
    /not a supported iCalendar export/
  );
  assert.throws(
    () => validateCalendarUrl("Other", "https://127.0.0.1/private.ics"),
    /not a supported iCalendar export/
  );
});
