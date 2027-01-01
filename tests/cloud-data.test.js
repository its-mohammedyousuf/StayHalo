import test from "node:test";
import assert from "node:assert/strict";
import {
  cloudRowToRecord,
  cloudRowsToStore,
  isUnclaimedLocalWorkspace,
  recordToCloudRow
} from "../src/cloud-data.js";

const row = {
  id: "50c1cbbe-d52c-480a-a806-cbd5f7c75cc1",
  owner_id: "44b9d1c7-836a-4c79-8f25-790b30c80580",
  legacy_id: "willow-wave",
  name: "Willow House",
  settings: { wifiName: "Guest", theme: "sage", privateExtra: "not saved back" },
  guest: { name: "Alex Example", checkInDate: "2027-01-02", bookingCode: "host-only" }
};

test("maps cloud rows to the existing property store without losing property identity", () => {
  const record = cloudRowToRecord(row);
  assert.equal(record.id, row.id);
  assert.equal(record.legacyId, row.legacy_id);
  assert.equal(record.property.name, row.name);
  assert.equal(record.property.wifiName, "Guest");
  assert.equal(record.guest.bookingCode, "host-only");
});

test("cloud writes use an explicit property and guest field allowlist", () => {
  const record = cloudRowToRecord(row);
  const payload = recordToCloudRow(record, row.owner_id);
  assert.equal(payload.owner_id, row.owner_id);
  assert.equal(payload.settings.privateExtra, undefined);
  assert.equal(payload.guest.bookingCode, "host-only");
  assert.throws(() => recordToCloudRow({ ...record, property: { name: " " } }, row.owner_id), /incomplete property/);
});

test("cloud store keeps the selected property when possible and rejects malformed rows", () => {
  const second = { ...row, id: "60c1cbbe-d52c-480a-a806-cbd5f7c75cc2", legacy_id: "second" };
  const store = cloudRowsToStore([row, second], {
    properties: [cloudRowToRecord(second)],
    activePropertyId: second.id
  });
  assert.equal(store.activePropertyId, second.id);
  assert.equal(cloudRowsToStore([], null), null);
  assert.throws(() => cloudRowToRecord({ name: "Missing ID" }), /missing its property ID/);
  assert.throws(() => recordToCloudRow({ ...cloudRowToRecord(row), property: { name: "" } }, row.owner_id), /incomplete property/);
});

test("local workspaces associated with a cloud account are not offered to another account for import", () => {
  assert.equal(isUnclaimedLocalWorkspace(null), true);
  assert.equal(isUnclaimedLocalWorkspace(""), true);
  assert.equal(isUnclaimedLocalWorkspace("44b9d1c7-836a-4c79-8f25-790b30c80580"), false);
});
