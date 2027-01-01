import "dotenv/config";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { applyCalendarStay, guestNameFromSummary, nextAvailableStay, parseIcs } from "./calendar-utils.js";
import { validateCalendarUrl } from "./calendar-url.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const distDirectory = resolve(root, "dist");
const dataDirectory = resolve(root, process.env.STAYHALO_DATA_DIR || "data");
const stateFile = join(dataDirectory, "stayhalo.json");
const feedsFile = join(dataDirectory, "calendar-feeds.json");
const tvTokensFile = join(dataDirectory, "tv-access-tokens.json");
const pinFile = join(dataDirectory, "admin-pin.txt");
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
const tlsCertificatePath = process.env.STAYHALO_TLS_CERT;
const tlsKeyPath = process.env.STAYHALO_TLS_KEY;
const tlsConfigured = Boolean(tlsCertificatePath && tlsKeyPath);
const loopbackHosts = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
if (Boolean(tlsCertificatePath) !== Boolean(tlsKeyPath)) {
  throw new Error("Set both STAYHALO_TLS_CERT and STAYHALO_TLS_KEY to enable HTTPS.");
}
if (!tlsConfigured && !loopbackHosts.has(host)) {
  throw new Error("Binding to a network interface requires HTTPS. Configure a TLS certificate and key.");
}
const adminSessions = new Map();
const sessionLifetime = 8 * 60 * 60 * 1000;
let adminPin = process.env.STAYHALO_ADMIN_PIN;
let failedPinAttempts = 0;
let pinLockedUntil = 0;
const syncingProperties = new Set();

await mkdir(dataDirectory, { recursive: true });
if (!adminPin) {
  try {
    adminPin = (await readFile(pinFile, "utf8")).trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    adminPin = String(randomInt(100000, 1000000));
    await writeFile(pinFile, adminPin, { mode: 0o600, flag: "wx" });
    console.log(`\nElora Stay host PIN (keep private): ${adminPin}\n`);
  }
  console.log("Host PIN is stored in data/admin-pin.txt.");
}

function json(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function authorized(request) {
  const supplied = request.headers.authorization?.replace(/^Bearer\s+/i, "") || "";
  const expiresAt = adminSessions.get(supplied);
  if (!expiresAt || expiresAt <= Date.now()) {
    adminSessions.delete(supplied);
    return false;
  }
  return true;
}

function publicGuestState(record) {
  const propertyFields = [
    "name", "address", "wifiName", "wifiPassword", "checkIn", "checkOut",
    "contact", "emergency", "rules", "welcomeMessage", "announcement",
    "qrMode", "guestLink", "theme", "showGuestName", "guide"
  ];
  const guestName = record.property.showGuestName
    ? String(record.guest.name || "").trim().split(/\s+/)[0] || ""
    : "";
  const property = Object.fromEntries(propertyFields.map((field) => [field, record.property[field]]));
  property.guide = Array.isArray(record.property.guide)
    ? record.property.guide.map((place) => ({ title: place.title, detail: place.detail }))
    : [];
  return {
    property,
    guest: {
      name: guestName,
      checkInDate: record.guest.checkInDate,
      checkOutDate: record.guest.checkOutDate
    }
  };
}

async function readFeeds() {
  try {
    return JSON.parse(await readFile(feedsFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { feeds: [] };
    throw error;
  }
}

async function writeFeeds(value) {
  await writeFile(feedsFile, JSON.stringify(value, null, 2), { mode: 0o600 });
}

async function readTvTokens() {
  try {
    const tokens = JSON.parse(await readFile(tvTokensFile, "utf8"));
    if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) {
      throw new Error("Stored TV access tokens are invalid.");
    }
    return Object.assign(Object.create(null), tokens);
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeTvTokens(value) {
  await writeFile(tvTokensFile, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function hashTvToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function matchesTvToken(storedHash, token) {
  if (typeof storedHash !== "string" || !/^[0-9a-f]{64}$/.test(storedHash)
    || typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return false;
  const expected = Buffer.from(storedHash, "hex");
  const supplied = Buffer.from(hashTvToken(token), "hex");
  return timingSafeEqual(expected, supplied);
}

function publicFeed(feed) {
  return {
    id: feed.id,
    name: feed.name,
    platform: feed.platform,
    lastSyncedAt: feed.lastSyncedAt || "",
    lastStatus: feed.lastStatus || "Not synced",
    lastError: feed.lastError || ""
  };
}

function checkCalendarUrl(platform, value) {
  return validateCalendarUrl(platform, value, (process.env.STAYHALO_CALENDAR_HOSTS || "").split(","));
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readStore() {
  try {
    return JSON.parse(await readFile(stateFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Save the host workspace before syncing calendars.");
    throw error;
  }
}

function getPropertyRecord(state, propertyId) {
  if (Array.isArray(state.properties)) {
    return state.properties.find((record) => record.id === propertyId);
  }
  if (state.property && state.guest && (state.activePropertyId || "primary") === propertyId) {
    return { id: propertyId, property: state.property, guest: state.guest };
  }
  return null;
}

async function performCalendarSync(propertyId) {
  const state = await readStore();
  const record = getPropertyRecord(state, propertyId);
  if (!record) throw new Error("Property not found.");

  const feedState = await readFeeds();
  const propertyFeeds = feedState.feeds.filter((feed) => feed.propertyId === propertyId);
  if (!propertyFeeds.length) throw new Error("Add a calendar feed for this property first.");

  const fetchedEvents = [];
  let successfulFeeds = 0;
  for (const feed of propertyFeeds) {
    try {
      const url = checkCalendarUrl(feed.platform, feed.url);
      const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      if (response.status >= 300 && response.status < 400) {
        throw new Error("The calendar host redirected the request. Check the export URL in its calendar settings.");
      }
      if (!response.ok) throw new Error(`Calendar host returned HTTP ${response.status}.`);
      const size = Number(response.headers.get("content-length") || 0);
      if (size > 1024 * 1024) throw new Error("The calendar file is too large to import.");
      const calendarText = await response.text();
      if (calendarText.length > 1024 * 1024) throw new Error("The calendar file is too large to import.");
      const events = parseIcs(calendarText);
      if (!events.length) throw new Error("No valid reservations were found in this calendar.");
      successfulFeeds += 1;
      feed.lastSyncedAt = new Date().toISOString();
      feed.lastStatus = "Connected";
      feed.lastError = "";
      for (const event of events) {
        fetchedEvents.push({ ...event, platform: feed.platform });
      }
    } catch (error) {
      feed.lastSyncedAt = new Date().toISOString();
      feed.lastStatus = "Needs attention";
      feed.lastError = error.message || "The calendar feed could not be read.";
    }
  }
  await writeFeeds(feedState);

  if (!successfulFeeds) {
    return { updated: false, feeds: propertyFeeds.map(publicFeed) };
  }

  const staysByDates = new Map();
  for (const event of fetchedEvents) {
    if (event.status === "CANCELLED" || /^(?:blocked|not available|owner block)/i.test(event.summary)) continue;
    const key = `${event.start}|${event.end}`;
    const existing = staysByDates.get(key);
    if (!existing) {
      staysByDates.set(key, { ...event, platforms: [event.platform] });
      continue;
    }
    if (!existing.platforms.includes(event.platform)) existing.platforms.push(event.platform);
    if (!guestNameFromSummary(existing.summary) && guestNameFromSummary(event.summary)) {
      existing.summary = event.summary;
    }
  }

  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const stay = nextAvailableStay([...staysByDates.values()], today);
  const updated = applyCalendarStay(record, stay ? {
    name: guestNameFromSummary(stay.summary),
    checkInDate: stay.start,
    checkOutDate: stay.end,
    source: stay.platforms.join(" + ")
  } : null);
  if (updated) {
    await writeFile(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  }
  return { updated, feeds: propertyFeeds.map(publicFeed) };
}

async function syncCalendarProperty(propertyId) {
  if (syncingProperties.has(propertyId)) throw new Error("A sync for this property is already running.");
  syncingProperties.add(propertyId);
  try {
    return await performCalendarSync(propertyId);
  } finally {
    syncingProperties.delete(propertyId);
  }
}

async function syncDueCalendars() {
  const feedState = await readFeeds();
  const cutoff = Date.now() - 15 * 60 * 1000;
  const dueProperties = [...new Set(feedState.feeds
    .filter((feed) => !feed.lastSyncedAt || Date.parse(feed.lastSyncedAt) < cutoff)
    .map((feed) => feed.propertyId))];
  for (const propertyId of dueProperties) {
    try {
      await syncCalendarProperty(propertyId);
    } catch (error) {
      console.error(`Calendar sync failed for property ${propertyId}.`, error);
    }
  }
}

async function handleApi(request, response, pathname) {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);

  if (request.method === "GET" && pathname === "/api/health") {
    json(response, 200, { ok: true });
    return true;
  }

  if (request.method === "GET" && pathname === "/api/guest-state") {
    const propertyId = requestUrl.searchParams.get("propertyId") || "";
    const token = requestUrl.searchParams.get("token") || "";
    const tvTokens = await readTvTokens();
    if (!propertyId || !matchesTvToken(tvTokens[propertyId], token)) {
      json(response, 404, { error: "This guest screen is not available." });
      return true;
    }
    let state;
    try {
      state = JSON.parse(await readFile(stateFile, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") {
        json(response, 404, { error: "This guest screen is not available." });
        return true;
      }
      throw error;
    }
    const record = getPropertyRecord(state, propertyId);
    if (!record) {
      json(response, 404, { error: "This guest screen is not available." });
      return true;
    }
    json(response, 200, publicGuestState(record));
    return true;
  }

  if (request.method === "POST" && pathname === "/api/tv-link") {
    if (!authorized(request)) {
      json(response, 401, { error: "Unlock host editing to manage TV links." });
      return true;
    }
    const body = await readRequestBody(request);
    if (typeof body?.propertyId !== "string" || !body.propertyId) {
      json(response, 400, { error: "Choose a property before creating its TV link." });
      return true;
    }
    const state = await readStore();
    if (!getPropertyRecord(state, body.propertyId)) {
      json(response, 404, { error: "Property not found." });
      return true;
    }
    const token = randomBytes(32).toString("hex");
    const tvTokens = await readTvTokens();
    tvTokens[body.propertyId] = hashTvToken(token);
    await writeTvTokens(tvTokens);
    json(response, 201, { token });
    return true;
  }

  if (request.method === "GET" && pathname === "/api/feeds") {
    if (!authorized(request)) {
      json(response, 401, { error: "Unlock host editing to view connected calendars." });
      return true;
    }
    const propertyId = requestUrl.searchParams.get("propertyId") || "";
    const feeds = await readFeeds();
    json(response, 200, { feeds: feeds.feeds.filter((feed) => feed.propertyId === propertyId).map(publicFeed) });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/feeds") {
    if (!authorized(request)) {
      json(response, 401, { error: "Unlock host editing to connect a calendar." });
      return true;
    }
    const body = await readRequestBody(request);
    if (!body || typeof body.propertyId !== "string" || typeof body.platform !== "string" || typeof body.url !== "string") {
      json(response, 400, { error: "Choose a property, platform, and calendar URL." });
      return true;
    }
    const state = await readStore();
    if (!getPropertyRecord(state, body.propertyId)) {
      json(response, 404, { error: "Select and save this property before connecting a calendar." });
      return true;
    }
    let url;
    try {
      url = checkCalendarUrl(body.platform, body.url);
    } catch (error) {
      json(response, 400, { error: error.message });
      return true;
    }
    const feeds = await readFeeds();
    const feed = {
      id: randomUUID(),
      propertyId: body.propertyId,
      platform: body.platform,
      name: String(body.name || body.platform).trim().slice(0, 80) || body.platform,
      url: url.href,
      lastStatus: "Syncing",
      lastError: ""
    };
    feeds.feeds.push(feed);
    await writeFeeds(feeds);
    const result = await syncCalendarProperty(body.propertyId);
    json(response, 201, { ...result, feeds: result.feeds, message: result.updated ? "Calendar connected and next stay imported." : "Calendar saved; no upcoming reservation was found." });
    return true;
  }

  if (request.method === "DELETE" && pathname === "/api/feeds") {
    if (!authorized(request)) {
      json(response, 401, { error: "Unlock host editing to remove a calendar." });
      return true;
    }
    const body = await readRequestBody(request);
    const feedState = await readFeeds();
    const previousCount = feedState.feeds.length;
    feedState.feeds = feedState.feeds.filter((feed) => !(feed.id === body.feedId && feed.propertyId === body.propertyId));
    if (feedState.feeds.length === previousCount) {
      json(response, 404, { error: "Calendar feed not found." });
      return true;
    }
    await writeFeeds(feedState);
    json(response, 200, { feeds: feedState.feeds.filter((feed) => feed.propertyId === body.propertyId).map(publicFeed) });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/sync") {
    if (!authorized(request)) {
      json(response, 401, { error: "Unlock host editing to sync calendars." });
      return true;
    }
    const body = await readRequestBody(request);
    const result = await syncCalendarProperty(body.propertyId);
    json(response, 200, result);
    return true;
  }

  if (request.method === "GET" && pathname === "/api/state") {
    if (!authorized(request)) {
      json(response, 401, { error: "Unlock host editing to view the host workspace." });
      return true;
    }
    let state = null;
    try {
      state = JSON.parse(await readFile(stateFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    json(response, 200, { state, serverName: "Elora Stay local host" });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/auth") {
    if (Date.now() < pinLockedUntil) {
      json(response, 429, { error: "Too many attempts. Wait five minutes before trying again." });
      return true;
    }
    const body = await readRequestBody(request);
    if (typeof body.pin !== "string" || body.pin.length > 32 || body.pin !== adminPin) {
      failedPinAttempts += 1;
      if (failedPinAttempts >= 6) {
        failedPinAttempts = 0;
        pinLockedUntil = Date.now() + 5 * 60 * 1000;
      }
      json(response, 401, { error: "That host PIN was not correct." });
      return true;
    }
    failedPinAttempts = 0;
    const token = randomBytes(32).toString("hex");
    adminSessions.set(token, Date.now() + sessionLifetime);
    json(response, 200, { token });
    return true;
  }

  if (request.method === "DELETE" && pathname === "/api/auth") {
    if (!authorized(request)) {
      json(response, 401, { error: "Host editing is already locked or the session expired." });
      return true;
    }
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, "") || "";
    adminSessions.delete(token);
    json(response, 200, { locked: true });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/state") {
    if (!authorized(request)) {
      json(response, 401, { error: "Host editing is locked. Unlock it with the host PIN." });
      return true;
    }
    const body = await readRequestBody(request);
    const validProperties = Array.isArray(body?.properties)
      && body.properties.length > 0
      && body.properties.every((record) => record?.id && record.property && record.guest);
    if (!body || typeof body !== "object" || (!validProperties && !(body.property && body.guest))) {
      json(response, 400, { error: "The host settings are incomplete." });
      return true;
    }
    await writeFile(stateFile, JSON.stringify(body, null, 2), { mode: 0o600 });
    const existingFeeds = await readFeeds();
    const validIds = new Set(Array.isArray(body.properties)
      ? body.properties.map((record) => record.id)
      : [body.activePropertyId || "primary"]);
    const remainingFeeds = existingFeeds.feeds.filter((feed) => validIds.has(feed.propertyId));
    if (remainingFeeds.length !== existingFeeds.feeds.length) {
      await writeFeeds({ feeds: remainingFeeds });
    }
    const tvTokens = await readTvTokens();
    const remainingTvTokens = Object.fromEntries(
      Object.entries(tvTokens).filter(([propertyId]) => validIds.has(propertyId))
    );
    if (Object.keys(remainingTvTokens).length !== Object.keys(tvTokens).length) {
      await writeTvTokens(remainingTvTokens);
    }
    json(response, 200, { saved: true });
    return true;
  }

  json(response, 404, { error: "Not found." });
  return true;
}

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};

async function serveFile(request, response, pathname) {
  const requestedPath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const filePath = resolve(distDirectory, `.${requestedPath}`);
  if (filePath !== distDirectory && !filePath.startsWith(`${distDirectory}${sep}`)) {
    response.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const content = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    });
    response.end(content);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (extname(pathname)) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(await readFile(join(distDirectory, "index.html")));
  }
}

const handleRequest = async (request, response) => {
  try {
    const pathname = new URL(request.url, `http://${request.headers.host || "localhost"}`).pathname;
    if (pathname.startsWith("/api/")) {
      await handleApi(request, response, pathname);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
      return;
    }
    await serveFile(request, response, pathname);
  } catch (error) {
    console.error("Elora Stay request failed.", error);
    if (!response.headersSent) json(response, 500, { error: "The host server could not complete that request." });
    else response.destroy();
  }
};
const server = tlsConfigured
  ? createHttpsServer({
    cert: await readFile(tlsCertificatePath),
    key: await readFile(tlsKeyPath)
  }, handleRequest)
  : createHttpServer(handleRequest);

server.listen(port, host, () => {
  const protocol = tlsConfigured ? "https" : "http";
  if (tlsConfigured) {
    console.log(`Elora Stay HTTPS listener bound to ${host}:${port}.`);
    console.log("Use a hostname covered by a certificate trusted by the TV or browser.");
  } else {
    console.log(`Elora Stay is ready on ${protocol}://localhost:${port}`);
    console.log("Loopback-only mode: this server is accessible from this computer, not other devices.");
  }
  console.log("Keep this terminal and host computer running while the TV uses the guide.");
});

const calendarSyncTimer = setInterval(() => {
  syncDueCalendars().catch((error) => console.error("Scheduled calendar sync failed.", error));
}, 15 * 60 * 1000);
calendarSyncTimer.unref();
