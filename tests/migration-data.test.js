import test from "node:test";
import assert from "node:assert/strict";
import { prepareLegacyMigration } from "../scripts/migration-data.js";

const ownerId = "44b9d1c7-836a-4c79-8f25-790b30c80580";
const property = {
  id: "local-primary",
  property: {
    name: "Willow House",
    wifiName: "Guest network",
    wifiPassword: "synthetic-password",
    theme: "sage",
    showGuestName: false,
    guide: [{ title: "Cafe", detail: "Around the corner", internalNote: "private host note" }],
    internalNote: "must not migrate"
  },
  guest: {
    name: "Sam Example",
    checkInDate: "2027-01-02",
    checkOutDate: "2027-01-05",
    bookingCode: "synthetic-booking-code",
    internalNote: "must not migrate"
  }
};

test("prepares only the supported owner property and guest fields", () => {
  const result = prepareLegacyMigration({ properties: [property] }, { feeds: [] }, ownerId);
  assert.equal(result.properties.length, 1);
  assert.equal(result.properties[0].owner_id, ownerId);
  assert.equal(result.properties[0].legacy_id, "local-primary");
  assert.equal(result.properties[0].name, "Willow House");
  assert.equal(result.properties[0].settings.wifiPassword, "synthetic-password");
  assert.equal(result.properties[0].settings.internalNote, undefined);
  assert.deepEqual(result.properties[0].settings.guide, [{ title: "Cafe", detail: "Around the corner" }]);
  assert.equal(result.properties[0].guest.bookingCode, "synthetic-booking-code");
  assert.equal(result.properties[0].guest.internalNote, undefined);
});

test("accepts a legacy single-property backup and rejects invalid tenant IDs or dates", () => {
  const legacyState = { activePropertyId: "old-primary", property: property.property, guest: property.guest };
  const result = prepareLegacyMigration(legacyState, { feeds: [] }, ownerId);
  assert.equal(result.properties[0].legacy_id, "old-primary");
  assert.throws(() => prepareLegacyMigration(legacyState, { feeds: [] }, "not-a-uuid"), /account ID is invalid/);
  assert.throws(() => prepareLegacyMigration({
    properties: [{ ...property, guest: { ...property.guest, checkInDate: "2027-02-30" } }]
  }, { feeds: [] }, ownerId), /not a valid calendar date/);
});

test("calendar feeds must belong to a migrated property and pass provider URL validation", () => {
  const feed = {
    id: "local-feed",
    propertyId: property.id,
    platform: "Booking.com",
    name: "Primary calendar",
    url: "https://ical.booking.com/v1/export?token=synthetic"
  };
  const result = prepareLegacyMigration({ properties: [property] }, { feeds: [feed] }, ownerId);
  assert.equal(result.feeds.length, 1);
  assert.equal(result.feeds[0].property_legacy_id, property.id);
  assert.throws(() => prepareLegacyMigration({ properties: [property] }, {
    feeds: [{ ...feed, propertyId: "another-property" }]
  }, ownerId), /missing its property/);
  assert.throws(() => prepareLegacyMigration({ properties: [property] }, {
    feeds: [{ ...feed, url: "https://example.com/private.ics" }]
  }, ownerId), /not a supported iCalendar export/);
});
