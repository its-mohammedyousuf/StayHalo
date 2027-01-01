const propertyFields = [
  "address", "wifiName", "wifiPassword", "checkIn", "checkOut", "contact",
  "emergency", "rules", "welcomeMessage", "announcement", "qrMode", "guestLink",
  "theme", "showGuestName", "guide", "source"
];
const guestFields = ["name", "checkInDate", "checkOutDate", "bookingCode"];

export function cloudRowToRecord(row) {
  if (!row || typeof row.id !== "string" || !row.id) {
    throw new Error("Cloud property data is missing its property ID.");
  }
  const property = row.settings && typeof row.settings === "object" && !Array.isArray(row.settings)
    ? row.settings
    : {};
  const guest = row.guest && typeof row.guest === "object" && !Array.isArray(row.guest)
    ? row.guest
    : {};
  return {
    id: row.id,
    legacyId: typeof row.legacy_id === "string" ? row.legacy_id : null,
    property: { ...property, name: row.name },
    guest
  };
}

export function recordToCloudRow(record, ownerId) {
  if (!record || typeof record.id !== "string" || !record.id
    || typeof record.property?.name !== "string" || !record.property.name.trim()
    || typeof ownerId !== "string" || !ownerId) {
    throw new Error("Cannot save an incomplete property to the cloud.");
  }
  const settings = Object.fromEntries(propertyFields
    .filter((field) => record.property[field] !== undefined)
    .map((field) => [field, record.property[field]]));
  const guest = Object.fromEntries(guestFields
    .filter((field) => record.guest?.[field] !== undefined)
    .map((field) => [field, record.guest[field]]));
  return {
    id: record.id,
    owner_id: ownerId,
    legacy_id: typeof record.legacyId === "string" ? record.legacyId : null,
    name: record.property.name.trim(),
    settings,
    guest
  };
}

export function cloudRowsToStore(rows, previousStore) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const properties = rows.map(cloudRowToRecord);
  const active = properties.find((record) =>
    record.id === previousStore?.activePropertyId
    || record.legacyId === previousStore?.activePropertyId
  ) || properties[0];
  return { properties, activePropertyId: active.id };
}

export function isUnclaimedLocalWorkspace(accountId) {
  return typeof accountId !== "string" || accountId.length === 0;
}
