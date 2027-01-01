import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const serverPath = fileURLToPath(new URL("../server.js", import.meta.url));

async function unusedPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("host state is private and each public TV endpoint returns only one guest view", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "elora-stay-api-test-"));
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const fetchMockPath = join(dataDirectory, "calendar-fetch-mock.mjs");
  await writeFile(fetchMockPath, [
    "const originalFetch = globalThis.fetch;",
    "globalThis.fetch = async (input, options) => {",
    "  const url = new URL(input);",
    "  if (url.hostname !== 'ical.booking.com') return originalFetch(input, options);",
    "  return new Response([",
    "    'BEGIN:VCALENDAR',",
    "    'BEGIN:VEVENT',",
    "    'DTSTART;VALUE=DATE:20270103',",
    "    'DTEND;VALUE=DATE:20270106',",
    "    'SUMMARY:Not available',",
    "    'END:VEVENT',",
    "    'END:VCALENDAR'",
    "  ].join('\\r\\n'), { headers: { 'content-type': 'text/calendar' } });",
    "};"
  ].join("\n"));
  const unsafeServer = spawn(process.execPath, [serverPath], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      ...process.env,
      HOST: "0.0.0.0",
      PORT: String(port),
      STAYHALO_ADMIN_PIN: "123456",
      STAYHALO_DATA_DIR: dataDirectory
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let unsafeOutput = "";
  unsafeServer.stdout.on("data", (chunk) => { unsafeOutput += chunk; });
  unsafeServer.stderr.on("data", (chunk) => { unsafeOutput += chunk; });
  const unsafeExitCode = await new Promise((resolve, reject) => {
    unsafeServer.once("error", reject);
    unsafeServer.once("exit", resolve);
  });
  assert.notEqual(unsafeExitCode, 0);
  assert.match(unsafeOutput, /Binding to a network interface requires HTTPS/);

  const child = spawn(process.execPath, ["--import", pathToFileURL(fetchMockPath).href, serverPath], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      STAYHALO_ADMIN_PIN: "123456",
      STAYHALO_DATA_DIR: dataDirectory
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverOutput = "";
  child.stdout.on("data", (chunk) => { serverOutput += chunk; });
  child.stderr.on("data", (chunk) => { serverOutput += chunk; });
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 3000);
    });
    await rm(dataDirectory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Elora Stay API test server exited before starting.\n${serverOutput}`);
    try {
      ready = (await fetch(`${origin}/api/health`)).ok;
      if (ready) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(ready, true, "test server should become available");

  const privateState = await fetch(`${origin}/api/state`);
  assert.equal(privateState.status, 401);

  const loginResponse = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "123456" })
  });
  assert.equal(loginResponse.status, 200);
  const { token } = await loginResponse.json();
  const authorization = { Authorization: `Bearer ${token}` };

  const state = {
    activePropertyId: "flat-a",
    properties: [
      {
        id: "flat-a",
        property: {
          name: "Flat A",
          wifiName: "Guest Wi-Fi",
          wifiPassword: "guest-secret",
          internalBillingNote: "owner-only",
          showGuestName: true,
          guide: [{ title: "Cafe", detail: "Nearby", internalNote: "not for guests" }]
        },
        guest: {
          name: "Taylor",
          checkInDate: "2027-01-03",
          checkOutDate: "2027-01-06",
          bookingCode: "private-booking-code"
        }
      },
      {
        id: "flat-b",
        property: { name: "Flat B", wifiPassword: "other-flat-password", showGuestName: false },
        guest: { name: "Jordan Lastname", checkInDate: "", checkOutDate: "", bookingCode: "" }
      }
    ]
  };
  const saveResponse = await fetch(`${origin}/api/state`, {
    method: "POST",
    headers: { ...authorization, "Content-Type": "application/json" },
    body: JSON.stringify(state)
  });
  assert.equal(saveResponse.status, 200);

  const unauthenticatedTvLink = await fetch(`${origin}/api/tv-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ propertyId: "flat-a" })
  });
  assert.equal(unauthenticatedTvLink.status, 401);

  const createTvLink = async (propertyId) => {
    const response = await fetch(`${origin}/api/tv-link`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId })
    });
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.match(result.token, /^[0-9a-f]{64}$/);
    return result.token;
  };
  let flatAToken = await createTvLink("flat-a");
  const flatBToken = await createTvLink("flat-b");
  assert.equal((await readFile(join(dataDirectory, "tv-access-tokens.json"), "utf8")).includes(flatAToken), false);

  const calendarResponse = await fetch(`${origin}/api/feeds`, {
    method: "POST",
    headers: { ...authorization, "Content-Type": "application/json" },
    body: JSON.stringify({
      propertyId: "flat-a",
      platform: "Booking.com",
      url: "https://ical.booking.com/v1/export?token=test-token",
      name: "Primary calendar"
    })
  });
  assert.equal(calendarResponse.status, 201);
  assert.equal((await calendarResponse.json()).updated, false);
  const stateAfterEmptyCalendar = await fetch(`${origin}/api/state`, { headers: authorization });
  const savedAfterEmptyCalendar = (await stateAfterEmptyCalendar.json()).state.properties[0];
  assert.equal(savedAfterEmptyCalendar.guest.name, "Taylor");
  assert.equal(savedAfterEmptyCalendar.guest.checkInDate, "2027-01-03");
  assert.equal(savedAfterEmptyCalendar.guest.checkOutDate, "2027-01-06");

  assert.equal((await fetch(`${origin}/api/guest-state?propertyId=flat-a`)).status, 404);
  assert.equal((await fetch(`${origin}/api/guest-state?propertyId=flat-b&token=${flatAToken}`)).status, 404);
  const guestResponse = await fetch(`${origin}/api/guest-state?propertyId=flat-a&token=${flatAToken}`);
  assert.equal(guestResponse.status, 200);
  const guestView = await guestResponse.json();
  assert.equal(guestView.property.name, "Flat A");
  assert.equal(guestView.property.wifiPassword, "guest-secret");
  assert.equal("internalBillingNote" in guestView.property, false);
  assert.deepEqual(Object.keys(guestView.guest).sort(), ["checkInDate", "checkOutDate", "name"]);
  assert.equal(guestView.guest.name, "Taylor");
  assert.equal("internalNote" in guestView.property.guide[0], false);
  assert.equal(JSON.stringify(guestView).includes("private-booking-code"), false);
  assert.equal(JSON.stringify(guestView).includes("other-flat-password"), false);
  assert.equal((await fetch(`${origin}/api/guest-state?propertyId=unknown`)).status, 404);
  const hiddenNameResponse = await fetch(`${origin}/api/guest-state?propertyId=flat-b&token=${flatBToken}`);
  assert.equal((await hiddenNameResponse.json()).guest.name, "");

  const previousFlatAToken = flatAToken;
  flatAToken = await createTvLink("flat-a");
  assert.equal((await fetch(`${origin}/api/guest-state?propertyId=flat-a&token=${previousFlatAToken}`)).status, 404);
  assert.equal((await fetch(`${origin}/api/guest-state?propertyId=flat-a&token=${flatAToken}`)).status, 200);

  const hostResponse = await fetch(`${origin}/api/state`, { headers: authorization });
  assert.equal(hostResponse.status, 200);
  assert.equal((await hostResponse.json()).state.properties.length, 2);

  const deletePropertyResponse = await fetch(`${origin}/api/state`, {
    method: "POST",
    headers: { ...authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ activePropertyId: "flat-b", properties: [state.properties[1]] })
  });
  assert.equal(deletePropertyResponse.status, 200);
  assert.equal((await fetch(`${origin}/api/guest-state?propertyId=flat-a&token=${flatAToken}`)).status, 404);

  const lockResponse = await fetch(`${origin}/api/auth`, { method: "DELETE", headers: authorization });
  assert.equal(lockResponse.status, 200);
  assert.equal((await fetch(`${origin}/api/state`, { headers: authorization })).status, 401);
});
