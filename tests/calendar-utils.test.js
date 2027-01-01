import test from "node:test";
import assert from "node:assert/strict";
import { guestNameFromSummary, nextAvailableStay, parseIcs } from "../calendar-utils.js";
import {
  applyCalendarStay,
  fetchCalendarEvents,
  nextCalendarStay
} from "../supabase/functions/_shared/calendar.js";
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
  assert.equal(
    validateCalendarUrl("Other", "https://ical.booking.com/v1/export").hostname,
    "ical.booking.com"
  );
  assert.equal(
    validateCalendarUrl("Other", "https://custom.example/private.ics", ["custom.example"]).hostname,
    "custom.example"
  );
});

test("calendar sync merges duplicate platform stays and chooses the next valid reservation", () => {
  const stay = nextCalendarStay([
    { summary: "Reserved", start: "2027-01-08", end: "2027-01-11", status: "", platform: "Booking.com" },
    { summary: "Reserved - Ana", start: "2027-01-08", end: "2027-01-11", status: "", platform: "Airbnb" },
    { summary: "Not available", start: "2027-01-05", end: "2027-01-07", status: "", platform: "Vrbo" },
    { summary: "Reserved - Cancelled", start: "2027-01-06", end: "2027-01-09", status: "CANCELLED", platform: "Airbnb" }
  ], "2027-01-04");

  assert.deepEqual(stay, {
    name: "Ana",
    checkInDate: "2027-01-08",
    checkOutDate: "2027-01-11",
    source: "Booking.com + Airbnb"
  });
  assert.equal(nextCalendarStay([], "2027-01-04"), null);
});

test("calendar sync leaves existing guest details untouched when there is no upcoming stay", () => {
  const record = {
    guest: { name: "Returning Guest", checkInDate: "2027-02-01", checkOutDate: "2027-02-05" },
    property: { source: "Manual" }
  };
  const before = structuredClone(record);

  assert.equal(applyCalendarStay(record, null), false);
  assert.deepEqual(record, before);
});

test("calendar fetches refuse redirects, limit response size, and avoid returning failed URLs", async () => {
  const url = new URL("https://ical.booking.com/v1/export?token=private");
  let fetchOptions;
  const events = await fetchCalendarEvents(url, "Booking.com", async (_requestUrl, options) => {
    fetchOptions = options;
    return new Response([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270108",
      "DTEND;VALUE=DATE:20270110",
      "SUMMARY:Reserved - Priya",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n"));
  });
  assert.equal(fetchOptions.redirect, "manual");
  assert.equal(events[0].platform, "Booking.com");

  await assert.rejects(
    fetchCalendarEvents(url, "Booking.com", async () => new Response(null, { status: 302 })),
    /redirected/
  );
  await assert.rejects(
    fetchCalendarEvents(url, "Booking.com", async () => new Response("x".repeat(1024 * 1024 + 1))),
    /1 MB limit/
  );
  await assert.rejects(
    fetchCalendarEvents(url, "Booking.com", async () => { throw new Error(url.href); }),
    (error) => {
      assert.match(error.message, /Could not reach this calendar host/);
      assert.equal(error.message.includes(url.search), false);
      return true;
    }
  );
});
