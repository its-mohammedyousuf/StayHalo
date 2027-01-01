import { validateCalendarUrl } from "../calendar-url.js";

const propertyTextFields = [
  "address", "wifiName", "wifiPassword", "checkIn", "checkOut", "contact",
  "emergency", "rules", "welcomeMessage", "announcement", "guestLink", "source"
];
const guestTextFields = ["name", "bookingCode"];
const allowedPlatforms = new Set(["Booking.com", "Airbnb", "Agoda", "Vrbo", "Other"]);

function boundedText(value, label, maxLength) {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  if (value.length > maxLength) throw new Error(`${label} is too long to migrate.`);
  return value;
}

function validDate(value, label) {
  if (value === "") return value;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must be blank or an ISO calendar date.`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new Error(`${label} is not a valid calendar date.`);
  }
  return value;
}

function normalizeProperty(record, ownerId) {
  if (!record || typeof record !== "object" || !record.property || !record.guest) {
    throw new Error("A saved property is missing its property or guest details.");
  }
  const legacyId = boundedText(record.id, "Property ID", 128);
  const name = boundedText(record.property.name, "Property name", 120).trim();
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(legacyId) || !name) {
    throw new Error("Every property needs a supported ID and a name.");
  }

  const settings = {};
  for (const field of propertyTextFields) {
    const value = record.property[field];
    if (value !== undefined) settings[field] = boundedText(value, `Property ${field}`, 8192);
  }
  settings.theme = ["coast", "sage", "dusk"].includes(record.property.theme)
    ? record.property.theme
    : "coast";
  settings.qrMode = record.property.qrMode === "link" ? "link" : "wifi";
  settings.showGuestName = record.property.showGuestName !== false;
  settings.guide = Array.isArray(record.property.guide)
    ? record.property.guide.slice(0, 100).map((place) => ({
      title: boundedText(place?.title || "", "Guide title", 160),
      detail: boundedText(place?.detail || "", "Guide detail", 500)
    }))
    : [];

  const guest = {};
  for (const field of guestTextFields) {
    const value = record.guest[field];
    if (value !== undefined) guest[field] = boundedText(value, `Guest ${field}`, 256);
  }
  guest.checkInDate = validDate(record.guest.checkInDate || "", "Check-in date");
  guest.checkOutDate = validDate(record.guest.checkOutDate || "", "Check-out date");

  return { owner_id: ownerId, legacy_id: legacyId, name, settings, guest };
}

export function prepareLegacyMigration(state, feedsState, ownerId, additionalCalendarHosts = []) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(ownerId)) {
    throw new Error("The authenticated account ID is invalid.");
  }
  const records = Array.isArray(state?.properties)
    ? state.properties
    : state?.property && state?.guest
      ? [{ id: state.activePropertyId || "primary", property: state.property, guest: state.guest }]
      : null;
  if (!records?.length || records.length > 100) {
    throw new Error("The local backup must contain between 1 and 100 properties.");
  }

  const properties = records.map((record) => normalizeProperty(record, ownerId));
  const propertyIds = new Set(properties.map((record) => record.legacy_id));
  if (propertyIds.size !== properties.length) throw new Error("The local backup contains duplicate property IDs.");

  const legacyFeeds = Array.isArray(feedsState?.feeds) ? feedsState.feeds : [];
  if (legacyFeeds.length > 1000) throw new Error("The local backup contains too many calendar feeds.");
  const feedIds = new Set();
  const feeds = legacyFeeds.map((feed) => {
    const legacyId = boundedText(feed?.id, "Calendar feed ID", 128);
    const propertyId = boundedText(feed?.propertyId, "Calendar property ID", 128);
    const platform = boundedText(feed?.platform, "Calendar platform", 40);
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(legacyId)
      || !propertyIds.has(propertyId)
      || !allowedPlatforms.has(platform)) {
      throw new Error("A calendar feed is missing its property or has an unsupported platform.");
    }
    if (feedIds.has(legacyId)) throw new Error("The local backup contains duplicate calendar feed IDs.");
    feedIds.add(legacyId);
    const url = validateCalendarUrl(platform, boundedText(feed.url, "Calendar URL", 4096), additionalCalendarHosts);
    return {
      owner_id: ownerId,
      legacy_id: legacyId,
      property_legacy_id: propertyId,
      platform,
      name: boundedText(feed.name || platform, "Calendar feed name", 80).trim() || platform,
      url: url.href,
      last_synced_at: feed.lastSyncedAt && Number.isFinite(Date.parse(feed.lastSyncedAt))
        ? new Date(feed.lastSyncedAt).toISOString()
        : null,
      last_status: boundedText(feed.lastStatus || "Not synced", "Calendar feed status", 80)
    };
  });

  return { properties, feeds };
}
