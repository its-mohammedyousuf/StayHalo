import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts", "migrate-local-data.mjs");
const ownerId = "44b9d1c7-836a-4c79-8f25-790b30c80580";

async function runMigration(dataDirectory, projectUrl, overwrite = false) {
  const child = spawn(process.execPath, [script], {
    cwd: root,
    env: {
      ...process.env,
      STAYHALO_DATA_DIR: dataDirectory,
      SUPABASE_PROJECT_URL: projectUrl,
      SUPABASE_ANON_KEY: "synthetic-anon-key",
      STAYHALO_MIGRATION_EMAIL: "migration@example.test",
      STAYHALO_MIGRATION_PASSWORD: "synthetic-password",
      STAYHALO_MIGRATION_OVERWRITE: overwrite ? "true" : "false",
      STAYHALO_CALENDAR_HOSTS: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exitCode = await new Promise((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", resolveExit);
  });
  return { exitCode, output };
}

test("local migration backs up data, avoids overwrite by default, and supports explicit overwrite", async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "elora-stay-migration-test-"));
  const properties = new Map();
  const feeds = new Map();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    const send = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(value === null ? "" : JSON.stringify(value));
    };

    if (url.pathname === "/auth/v1/token") {
      assert.equal(body.email, "migration@example.test");
      send(200, { access_token: "synthetic-access-token", user: { id: ownerId } });
      return;
    }
    if (request.headers.authorization !== "Bearer synthetic-access-token") {
      send(401, { message: "Unauthorized" });
      return;
    }
    if (url.pathname === "/rest/v1/properties" && request.method === "POST") {
      const overwrite = request.headers.prefer.includes("merge-duplicates");
      for (const row of body) {
        const key = `${row.owner_id}:${row.legacy_id}`;
        if (overwrite || !properties.has(key)) properties.set(key, { ...row, id: properties.get(key)?.id || randomUUID() });
      }
      send(201, null);
      return;
    }
    if (url.pathname === "/rest/v1/properties" && request.method === "GET") {
      const selectedIds = url.searchParams.get("legacy_id").slice(4, -1).split(",");
      send(200, [...properties.values()].filter((row) =>
        row.owner_id === url.searchParams.get("owner_id").slice(3) && selectedIds.includes(row.legacy_id)
      ).map(({ id, legacy_id }) => ({ id, legacy_id })));
      return;
    }
    if (url.pathname === "/rest/v1/calendar_feeds" && request.method === "POST") {
      const overwrite = request.headers.prefer.includes("merge-duplicates");
      for (const row of body) {
        const key = `${row.owner_id}:${row.legacy_id}`;
        if (overwrite || !feeds.has(key)) feeds.set(key, row);
      }
      send(201, null);
      return;
    }
    send(404, { message: "Not found" });
  });

  try {
    await mkdir(dataDirectory, { recursive: true });
    const localState = {
      activePropertyId: "fixture-home",
      properties: [{
        id: "fixture-home",
        property: { name: "Synthetic Home", wifiName: "Synthetic Wi-Fi", wifiPassword: "synthetic-secret" },
        guest: { name: "Guest Example", checkInDate: "2027-01-02", checkOutDate: "2027-01-04" }
      }]
    };
    const localFeeds = {
      feeds: [{
        id: "fixture-feed",
        propertyId: "fixture-home",
        platform: "Booking.com",
        name: "Synthetic feed",
        url: "https://ical.booking.com/v1/export?token=synthetic-calendar-token"
      }]
    };
    const statePath = join(dataDirectory, "stayhalo.json");
    const feedsPath = join(dataDirectory, "calendar-feeds.json");
    await writeFile(statePath, JSON.stringify(localState));
    await writeFile(feedsPath, JSON.stringify(localFeeds));
    await new Promise((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolveListen);
    });
    const address = server.address();
    const projectUrl = `http://127.0.0.1:${address.port}`;

    const firstRun = await runMigration(dataDirectory, projectUrl);
    assert.equal(firstRun.exitCode, 0, firstRun.output);
    assert.match(firstRun.output, /Migrated 1 properties and 1 calendar feeds/);
    assert.equal(properties.get(`${ownerId}:fixture-home`).name, "Synthetic Home");
    assert.equal(feeds.get(`${ownerId}:fixture-feed`).url, localFeeds.feeds[0].url);

    const backupRoot = join(dataDirectory, "migration-backups");
    assert.equal((await readdir(backupRoot)).length, 1);
    const backupDir = join(backupRoot, (await readdir(backupRoot))[0]);
    assert.equal(await readFile(join(backupDir, "stayhalo.json"), "utf8"), JSON.stringify(localState));

    localState.properties[0].property.name = "Changed Local Name";
    await writeFile(statePath, JSON.stringify(localState));
    const safeRerun = await runMigration(dataDirectory, projectUrl);
    assert.equal(safeRerun.exitCode, 0, safeRerun.output);
    assert.equal(properties.get(`${ownerId}:fixture-home`).name, "Synthetic Home");

    const overwriteRun = await runMigration(dataDirectory, projectUrl, true);
    assert.equal(overwriteRun.exitCode, 0, overwriteRun.output);
    assert.equal(properties.get(`${ownerId}:fixture-home`).name, "Changed Local Name");
    assert.equal((await readdir(backupRoot)).length, 3);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
