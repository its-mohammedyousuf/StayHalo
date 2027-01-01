import "dotenv/config";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareLegacyMigration } from "./migration-data.js";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const dataDirectory = resolve(projectRoot, process.env.STAYHALO_DATA_DIR || "data");
const statePath = join(dataDirectory, "stayhalo.json");
const feedsPath = join(dataDirectory, "calendar-feeds.json");

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} in the local environment before migrating.`);
  return value;
}

function projectUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("SUPABASE_PROJECT_URL must be a valid Supabase project URL.");
  }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTPS Supabase project URL (HTTP is allowed only for a local Supabase instance).");
  }
  return url.origin;
}

async function readJson(path, optional = false) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (optional && error.code === "ENOENT") return { feeds: [] };
    if (error.code === "ENOENT") throw new Error("The local Elora Stay backup file was not found.");
    if (error instanceof SyntaxError) throw new Error("A local Elora Stay backup file is not valid JSON.");
    throw error;
  }
}

async function requestJson(url, options, label) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error(`${label} could not reach Supabase. Check the URL and network connection.`);
  }
  if (!response.ok) throw new Error(`${label} failed with HTTP ${response.status}.`);
  const responseBody = await response.text();
  if (!responseBody) return null;
  try {
    return JSON.parse(responseBody);
  } catch {
    throw new Error(`${label} returned an invalid response from Supabase.`);
  }
}

async function createLocalBackup() {
  const timestamp = new Date().toISOString().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "");
  const backupDirectory = join(dataDirectory, "migration-backups", timestamp);
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
  await copyFile(statePath, join(backupDirectory, "stayhalo.json"));
  try {
    await copyFile(feedsPath, join(backupDirectory, "calendar-feeds.json"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return backupDirectory;
}

async function main() {
  const supabaseUrl = projectUrl(required("SUPABASE_PROJECT_URL"));
  const anonKey = required("SUPABASE_ANON_KEY");
  const email = required("STAYHALO_MIGRATION_EMAIL");
  const password = required("STAYHALO_MIGRATION_PASSWORD");
  const state = await readJson(statePath);
  const feedsState = await readJson(feedsPath, true);

  const login = await requestJson(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  }, "Supabase sign-in");
  if (!login?.access_token || !login.user?.id) {
    throw new Error("Supabase sign-in did not return an authenticated account.");
  }

  const extraHosts = (process.env.STAYHALO_CALENDAR_HOSTS || "").split(",");
  const migration = prepareLegacyMigration(state, feedsState, login.user.id, extraHosts);
  const backupDirectory = await createLocalBackup();
  const headers = {
    apikey: anonKey,
    Authorization: `Bearer ${login.access_token}`,
    "Content-Type": "application/json",
    Prefer: process.env.STAYHALO_MIGRATION_OVERWRITE === "true"
      ? "resolution=merge-duplicates,return=minimal"
      : "resolution=ignore-duplicates,return=minimal"
  };
  await requestJson(
    `${supabaseUrl}/rest/v1/properties?on_conflict=owner_id%2Clegacy_id`,
    { method: "POST", headers, body: JSON.stringify(migration.properties) },
    "Property migration"
  );
  const propertyQuery = new URLSearchParams({
    select: "id,legacy_id",
    owner_id: `eq.${login.user.id}`,
    legacy_id: `in.(${migration.properties.map((property) => property.legacy_id).join(",")})`
  });
  const properties = await requestJson(
    `${supabaseUrl}/rest/v1/properties?${propertyQuery}`,
    { method: "GET", headers },
    "Migrated property lookup"
  );
  const propertyIds = new Map((properties || []).map((property) => [property.legacy_id, property.id]));
  if (propertyIds.size !== migration.properties.length) {
    throw new Error("Supabase did not confirm every property. The local backup was retained.");
  }

  if (migration.feeds.length) {
    const feeds = migration.feeds.map(({ property_legacy_id, ...feed }) => ({
      ...feed,
      property_id: propertyIds.get(property_legacy_id)
    }));
    if (feeds.some((feed) => !feed.property_id)) {
      throw new Error("A calendar feed could not be matched to its migrated property. The local backup was retained.");
    }
    const feedHeaders = {
      ...headers,
      Prefer: process.env.STAYHALO_MIGRATION_OVERWRITE === "true"
        ? "resolution=merge-duplicates,return=minimal"
        : "resolution=ignore-duplicates,return=minimal"
    };
    await requestJson(
      `${supabaseUrl}/rest/v1/calendar_feeds?on_conflict=owner_id%2Clegacy_id`,
      { method: "POST", headers: feedHeaders, body: JSON.stringify(feeds) },
      "Calendar migration"
    );
  }

  console.log(`Migrated ${migration.properties.length} properties and ${migration.feeds.length} calendar feeds.`);
  console.log(`A private local backup was kept in ${backupDirectory}.`);
  console.log("The local JSON files were not deleted. Keep the backup private and test cloud access before changing devices.");
}

main().catch((error) => {
  console.error(error.message || "Elora Stay migration failed.");
  process.exitCode = 1;
});
