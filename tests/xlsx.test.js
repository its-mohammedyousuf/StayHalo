import test from "node:test";
import assert from "node:assert/strict";
import { createHostWorkbook } from "../supabase/functions/_shared/xlsx.js";

function readStoredZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = new Map();
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const size = view.getUint32(offset + 18, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const contentStart = offset + 30 + nameLength + extraLength;
    files.set(name, decoder.decode(bytes.subarray(contentStart, contentStart + size)));
    offset = contentStart + size;
  }
  return files;
}

test("creates a real XLSX package with only the approved host account columns", () => {
  const workbook = createHostWorkbook([{
    host_name: "=HYPERLINK(\"https://example.test\",\"Injected\")",
    email: "host@example.test",
    phone_e164: "+918792240757",
    registration_date: "2027-01-02T03:04:05.000Z",
    account_status: "active",
    property_count: 2,
    wifi_password: "must-not-export",
    guest_name: "must-not-export",
    calendar_url: "must-not-export"
  }]);

  assert.ok(workbook instanceof Uint8Array);
  assert.equal(new DataView(workbook.buffer).getUint32(0, true), 0x04034b50);
  const files = readStoredZip(workbook);
  assert.equal(files.size, 5);
  const sheet = files.get("xl/worksheets/sheet1.xml");
  assert.match(sheet, /Host name/);
  assert.match(sheet, /Registered email/);
  assert.match(sheet, /Phone number/);
  assert.match(sheet, /Registration date/);
  assert.match(sheet, /Account status/);
  assert.match(sheet, /Property count/);
  assert.match(sheet, /&quot;https:\/\/example\.test&quot;/);
  assert.doesNotMatch(sheet, /<f>/);
  assert.doesNotMatch(sheet, /must-not-export|wifi_password|calendar_url|guest_name/);
});
