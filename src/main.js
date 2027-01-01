import QRCode from "qrcode";
import { guestNameFromSummary, nextAvailableStay, parseIcs } from "../calendar-utils.js";
import "./styles.css";

const STORAGE_KEY = "stayhalo-data-v2";
const LEGACY_STORAGE_KEY = "stayhalo-data-v1";
const dateOffset = (days) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const starterData = {
  property: {
    name: "Your property",
    address: "",
    wifiName: "",
    wifiPassword: "",
    checkIn: "15:00",
    checkOut: "10:00",
    contact: "",
    emergency: "",
    rules: "",
    welcomeMessage: "We're so glad you're here.",
    announcement: "",
    qrMode: "wifi",
    guestLink: "",
    source: "Manual",
    theme: "coast",
    showGuestName: true,
    guide: []
  },
  guest: {
    name: "",
    checkInDate: "",
    checkOutDate: "",
    bookingCode: ""
  }
};

const brandMark = `<span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M3.5 11.2 12 4.8l8.5 6.4v8.1a1.2 1.2 0 0 1-1.2 1.2H4.7a1.2 1.2 0 0 1-1.2-1.2v-8.1Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9.2 20.2v-6.5h5.6v6.5" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="18.2" cy="5.3" r="2" fill="#d9bd92"/></svg></span>`;

function createDefaultStore() {
  const propertyId = "willow-wave";
  return {
    properties: [{
      id: propertyId,
      property: structuredClone(starterData.property),
      guest: structuredClone(starterData.guest)
    }],
    activePropertyId: propertyId
  };
}

function mergeStore(saved) {
  const records = Array.isArray(saved?.properties)
    ? saved.properties
    : saved?.property && saved?.guest
      ? [{ id: saved.activePropertyId || "primary", property: saved.property, guest: saved.guest }]
      : [];
  const properties = records
    .filter((record) => record && typeof record === "object")
    .map((record, index) => ({
      id: typeof record.id === "string" && record.id ? record.id : `property-${index + 1}`,
      property: { ...starterData.property, ...(record.property || {}) },
      guest: { ...starterData.guest, ...(record.guest || {}) }
    }));
  if (!properties.length) return createDefaultStore();
  const selectedId = properties.some((record) => record.id === saved.activePropertyId)
    ? saved.activePropertyId
    : properties[0].id;
  return { properties, activePropertyId: selectedId };
}

function loadData() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    return saved ? mergeStore(JSON.parse(saved)) : createDefaultStore();
  } catch (error) {
    console.error("Could not load saved StayHalo settings.", error);
    return createDefaultStore();
  }
}

async function saveToHost() {
  try {
    const response = await fetch("/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify(store)
    });
    if (response.status === 401) {
      adminToken = "";
      sessionStorage.removeItem("stayhalo-admin-token");
      renderAdmin();
      showToast("Host editing was locked. Unlock it again with the host PIN.", true);
      return;
    }
    if (!response.ok) throw new Error(`Host save failed (${response.status}).`);
    const status = document.querySelector("[data-save-status]");
    if (status) status.textContent = "Synced to host";
  } catch (error) {
    console.error("Could not sync settings to the StayHalo host.", error);
    const status = document.querySelector("[data-save-status]");
    if (status) status.textContent = "Saved here · host offline";
    showToast("Changes are saved on this device but could not reach the host server.", true);
  }
}

let store = loadData();
const activeRecord = () =>
  store.properties.find((record) => record.id === store.activePropertyId) || store.properties[0];
const data = {
  get property() { return activeRecord().property; },
  get guest() { return activeRecord().guest; }
};
let route = "overview";
let screen = "admin";
let guestSlide = 0;
let guestPropertyUnavailable = false;
let toastTimer;
let saveTimer;
let calendarFeeds = [];
let apiConnected = false;
let adminToken = sessionStorage.getItem("stayhalo-admin-token") || "";
const guestBackgrounds = [
  "/stay-background.jpg",
  "/backgrounds/forest.jpg",
  "/backgrounds/mountains.jpg",
  "/backgrounds/coast.jpg"
];
let guestBackgroundIndex = 0;
let guestBackgroundLayer = 0;
let guestBackgroundTimer;
let guestBackgroundPreload;

const app = document.querySelector("#app");
const escapeHtml = (value = "") =>
  String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);

const displayDate = (value, options = { weekday: "short", month: "short", day: "numeric" }) =>
  value ? new Date(`${value}T12:00:00`).toLocaleDateString(undefined, options) : "Add a date";

const setPath = (object, path, value) => {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce((current, key) => current[key], object);
  target[last] = value;
};

function createProperty(name) {
  const id = `property-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const property = structuredClone(starterData.property);
  Object.assign(property, {
    name,
    address: "",
    wifiName: "",
    wifiPassword: "",
    contact: "",
    emergency: "",
    source: "Manual",
    welcomeMessage: "Welcome. We're glad you're here.",
    announcement: "",
    guide: []
  });
  return {
    id,
    property,
    guest: { name: "Guest", checkInDate: "", checkOutDate: "", bookingCode: "" }
  };
}

function selectProperty(id) {
  if (!store.properties.some((record) => record.id === id)) return;
  store.activePropertyId = id;
  saveData();
  renderAdmin();
}

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    if (apiConnected && adminToken) {
      const status = document.querySelector("[data-save-status]");
      if (status) status.textContent = "Saving to host…";
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveToHost, 350);
    } else {
      updateSaveStatus();
    }
  } catch (error) {
    console.error("Could not save StayHalo settings.", error);
    showToast("Could not save changes. Check your browser storage settings.", true);
  }
}

function updateSaveStatus() {
  const status = document.querySelector("[data-save-status]");
  if (status) status.textContent = apiConnected ? (adminToken ? "Synced to host" : "Host ready · locked") : "Saved on this device";
}

function showToast(message, isError = false) {
  let toast = document.querySelector(".toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.className = "toast";
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.classList.toggle("toast-error", isError);
  toast.classList.add("toast-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("toast-visible"), 3000);
}

function inputField(label, path, value, type = "text", hint = "") {
  return `<label class="field">
    <span>${label}</span>
    <input type="${type}" data-path="${path}" value="${escapeHtml(value)}" ${type === "time" || type === "date" ? "" : 'autocomplete="off"'} ${isEditingLocked() ? "disabled" : ""} />
    ${hint ? `<small>${hint}</small>` : ""}
  </label>`;
}

function isEditingLocked() {
  return apiConnected && !adminToken;
}

function navItem(id, icon, label) {
  return `<button class="nav-item ${route === id ? "active" : ""}" data-route="${id}">
    <span class="nav-icon">${icon}</span><span>${label}</span>
  </button>`;
}

function propertyOptions() {
  return store.properties.map((record) =>
    `<option value="${escapeHtml(record.id)}" ${record.id === store.activePropertyId ? "selected" : ""}>${escapeHtml(record.property.name)}</option>`
  ).join("");
}

function renderAdmin() {
  app.innerHTML = `
    <div class="admin-shell">
      <aside class="sidebar">
        <a class="brand" href="#" data-route="overview" aria-label="StayHalo home">
          ${brandMark}<span>stayhalo</span>
        </a>
        <div class="workspace-label">YOUR PROPERTIES · ${store.properties.length}</div>
        <div class="property-chip"><span class="property-avatar">${escapeHtml(data.property.name.charAt(0).toUpperCase())}</span><span><b>${escapeHtml(data.property.name)}</b><small>${store.properties.length} ${store.properties.length === 1 ? "property" : "properties"}</small></span></div>
        <nav class="main-nav" aria-label="Main navigation">
          ${navItem("overview", "▦", "Overview")}
          ${navItem("arrival", "↗", "Guest & stay")}
          ${navItem("property", "⌂", "Property guide")}
          ${navItem("calendars", "▤", "Calendar import")}
        </nav>
        <div class="sidebar-bottom">
          <div class="free-card"><span class="free-mark">⌂</span><b>Free, for every host.</b><p>No trial. No paid tier. Your guest guide is yours.</p></div>
          <div class="profile-chip"><span class="profile-avatar">H</span><span><b>Host workspace</b><small>${apiConnected ? "Private home server" : "Saved on this device"}</small></span><span class="more">···</span></div>
        </div>
      </aside>
      <main class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <div class="breadcrumb">Workspace <span>/</span> <b>${routeLabel(route)}</b></div>
            <label class="top-property-picker"><span>PROPERTY</span><select data-property-picker aria-label="Select property">${propertyOptions()}</select></label>
          </div>
          <div class="top-actions">
            <span class="save-indicator"><i></i><span data-save-status>${apiConnected ? (adminToken ? "Synced to host" : "Host ready · locked") : "Saved on this device"}</span></span>
            <button class="button button-light" data-action="add-property" ${isEditingLocked() ? "disabled" : ""}>＋ Add property</button>
            ${apiConnected ? `<button class="button button-light" data-action="${adminToken ? "lock" : "unlock"}">${adminToken ? "Lock host editing" : "Unlock host editing"}</button>` : ""}
            <button class="button button-dark" data-action="open-guest"><span>▣</span> Open TV view <span class="button-arrow">↗</span></button>
          </div>
        </header>
        <div class="page-content">${renderRoute()}</div>
      </main>
    </div>`;
  renderQr();
      if (route === "calendars") loadCalendarFeeds();
}

function routeLabel(value) {
  return ({ overview: "Overview", arrival: "Guest & stay", property: "Property guide", calendars: "Calendar import" })[value];
}

function propertyGuestUrl(propertyId = store.activePropertyId) {
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("view", "guest");
  url.searchParams.set("propertyId", propertyId);
  return url.href;
}

function renderRoute() {
  if (route === "arrival") return renderArrival();
  if (route === "property") return renderProperty();
  if (route === "calendars") return renderCalendars();
  return renderOverview();
}

function renderOverview() {
  const firstName = data.guest.name.trim().split(/\s+/)[0] || "your guest";
  return `
    <div class="page-heading">
      <div><div class="eyebrow">YOUR WELCOME SPACE · ${store.properties.length} ${store.properties.length === 1 ? "PROPERTY" : "PROPERTIES"}</div><h1>Make their stay <em>feel special.</em></h1><p class="muted">A thoughtful first impression at ${escapeHtml(data.property.name)}.</p></div>
      <button class="button button-light" data-action="open-guest">Preview welcome screen <span>↗</span></button>
    </div>
    <section class="hero-card">
      <div class="hero-content">
        <div class="hero-label"><span class="live-dot"></span> YOUR TV WELCOME IS READY</div>
        <h2>Welcome, ${escapeHtml(firstName)}<br/><span>to ${escapeHtml(data.property.name)}.</span></h2>
        <p>${escapeHtml(data.property.welcomeMessage)}</p>
        <button class="button button-cream" data-action="open-guest">See the guest view <span>→</span></button>
      </div>
      <div class="hero-art" aria-hidden="true"><div class="sun"></div><div class="horizon"></div><div class="wave wave-one"></div><div class="wave wave-two"></div><div class="art-label">A little place<br/>to slow down.</div></div>
      <div class="hero-number"><span>01</span> / A WARM WELCOME</div>
    </section>
    <div class="section-heading"><div><h2>Your stay at a glance</h2><p>Keep the details fresh for every arrival.</p></div><button class="text-button" data-route="arrival">Edit stay details <span>→</span></button></div>
    <section class="stat-grid">
      <article class="stat-card"><span class="stat-icon lavender">↗</span><span class="stat-label">CHECK-IN</span><b>${escapeHtml(displayDate(data.guest.checkInDate))}</b><small>From ${escapeHtml(data.property.checkIn)}</small></article>
      <article class="stat-card"><span class="stat-icon peach">↙</span><span class="stat-label">CHECK-OUT</span><b>${escapeHtml(displayDate(data.guest.checkOutDate))}</b><small>By ${escapeHtml(data.property.checkOut)}</small></article>
      <article class="stat-card"><span class="stat-icon mint">⌁</span><span class="stat-label">BOOKED VIA</span><b>${escapeHtml(data.property.source)}</b><small>Calendar imported manually</small></article>
    </section>
    <div class="section-heading setup-heading"><div><h2>Your welcome, your way</h2><p>All the essentials, one easy screen.</p></div></div>
    <section class="setup-grid">
      <button class="setup-card" data-route="arrival"><span class="setup-symbol arrival-symbol">↗</span><span><b>Guest & stay details</b><small>Guest name, dates and check-in info</small></span><span class="card-arrow">→</span></button>
      <button class="setup-card" data-route="property"><span class="setup-symbol wifi-symbol">⌁</span><span><b>Property & Wi-Fi</b><small>Rules, Wi-Fi and local favourites</small></span><span class="card-arrow">→</span></button>
      <button class="setup-card" data-route="calendars"><span class="setup-symbol cal-symbol">▤</span><span><b>Booking calendar</b><small>Airbnb, Booking.com, Agoda + more</small></span><span class="card-arrow">→</span></button>
    </section>
    <div class="privacy-note"><span>◉</span><span>${apiConnected ? "<b>Your host panel and TV share this private home server.</b> Settings stay on the host computer and are not sent to a cloud account." : "<b>Your information stays on this device.</b> This free demo saves in this browser. Export a backup before switching devices."}</span><button class="text-button" data-action="export">Back up settings ↗</button></div>`;
}

function renderArrival() {
  return `
    <div class="page-heading"><div><div class="eyebrow">PERSONALIZE THE VISIT</div><h1>Guest & <em>stay.</em></h1><p class="muted">A few details make the welcome feel like theirs.</p></div><span class="saved-pill"><i></i> Auto-saves</span></div>
    <section class="form-card">
      <div class="form-card-heading"><div class="form-icon lavender">▦</div><div><h2>This reservation</h2><p>Change these details for each new booking.</p></div></div>
      <div class="form-grid">
        ${inputField("Guest name", "guest.name", data.guest.name, "text", "Shown on the welcome screen")}
        ${inputField("Booking platform", "property.source", data.property.source, "text", "Airbnb, Booking.com, Agoda or another source")}
        ${inputField("Check-in date", "guest.checkInDate", data.guest.checkInDate, "date")}
        ${inputField("Check-out date", "guest.checkOutDate", data.guest.checkOutDate, "date")}
        ${inputField("Check-in time", "property.checkIn", data.property.checkIn, "time")}
        ${inputField("Check-out time", "property.checkOut", data.property.checkOut, "time")}
      </div>
      <div class="form-divider"></div>
      ${inputField("Welcome message", "property.welcomeMessage", data.property.welcomeMessage, "text", "A short, personal note for your guest")}
    </section>
    <section class="helper-card"><span class="helper-icon">⌂</span><div><b>One easy step per reservation</b><p>Update the guest and dates here, or import an .ics calendar file to fill these in. No account connection needed.</p></div><button class="text-button" data-route="calendars">Import a calendar →</button></section>`;
}

function renderProperty() {
  return `
    <div class="page-heading"><div><div class="eyebrow">THE LITTLE DETAILS</div><h1>Your place, <em>your guide.</em></h1><p class="muted">Give guests what they need to settle in.</p></div><span class="saved-pill"><i></i> Auto-saves</span></div>
    <section class="form-card">
      <div class="form-card-heading"><div class="form-icon peach">⌂</div><div><h2>Property details</h2><p>These details stay the same between bookings.</p></div></div>
      <div class="form-grid">${inputField("Property name", "property.name", data.property.name)}${inputField("Neighbourhood / location", "property.address", data.property.address)}
        <label class="field"><span>TV colour style</span><select data-path="property.theme" ${isEditingLocked() ? "disabled" : ""}><option value="coast" ${data.property.theme === "coast" ? "selected" : ""}>Coastal</option><option value="sage" ${data.property.theme === "sage" ? "selected" : ""}>Sage</option><option value="dusk" ${data.property.theme === "dusk" ? "selected" : ""}>Dusk</option></select></label>
        <label class="field"><span>Guest name on TV</span><select data-path="property.showGuestName" ${isEditingLocked() ? "disabled" : ""}><option value="true" ${data.property.showGuestName ? "selected" : ""}>Show first name only</option><option value="false" ${!data.property.showGuestName ? "selected" : ""}>Hide guest name</option></select></label>
      </div>
      <label class="field field-full"><span>House notes & quiet hours</span><textarea rows="3" data-path="property.rules" ${isEditingLocked() ? "disabled" : ""}>${escapeHtml(data.property.rules)}</textarea><small>Share the house rules guests should know.</small></label>
      <label class="field field-full"><span>Guest announcement (optional)</span><textarea rows="2" data-path="property.announcement" ${isEditingLocked() ? "disabled" : ""}>${escapeHtml(data.property.announcement || "")}</textarea><small>Short updates appear on the TV, and refresh there within 30 seconds.</small></label>
    </section>
    <section class="form-card wifi-card">
      <div class="form-card-heading"><div class="form-icon mint">⌁</div><div><h2>Wi-Fi, without the awkward ask</h2><p>A locally generated QR code lets guests join in a scan.</p></div></div>
      <div class="wifi-layout"><div class="wifi-fields">
        ${inputField("Network name (SSID)", "property.wifiName", data.property.wifiName)}
        ${inputField("Network password", "property.wifiPassword", data.property.wifiPassword, "text", "Only displayed to guests on your welcome TV")}
        ${inputField("Host contact", "property.contact", data.property.contact, "tel")}
        ${inputField("Emergency number", "property.emergency", data.property.emergency, "tel")}
        <label class="field field-full"><span>QR code contains</span><select data-path="property.qrMode" ${isEditingLocked() ? "disabled" : ""}><option value="wifi" ${data.property.qrMode === "wifi" ? "selected" : ""}>Wi-Fi connection details</option><option value="link" ${data.property.qrMode === "link" ? "selected" : ""}>A guest information link</option></select></label>
        ${data.property.qrMode === "link" ? inputField("Guest information URL", "property.guestLink", data.property.guestLink, "url", "The link appears as a QR code on the TV.") : ""}
      </div><div class="qr-preview-card"><div class="qr-frame"><img data-qr alt="A locally generated Wi-Fi QR code" /></div><b>${data.property.qrMode === "link" ? "Your guest link" : "Scan to join Wi-Fi"}</b><small>Generated in your browser.<br/>Your password is not sent to a QR service.</small></div></div>
    </section>
    <section class="form-card">
      <div class="form-card-heading"><div class="form-icon peach">☼</div><div><h2>Nearby favourites</h2><p>Share a few personal recommendations (one per line).</p></div></div>
      <label class="field field-full"><span>Places to explore</span><textarea rows="4" data-path="property.guideText" ${isEditingLocked() ? "disabled" : ""}>${escapeHtml((data.property.guide || []).map((place) => `${place.title} — ${place.detail}`).join("\n"))}</textarea><small>Example: The Lanes — Great little shops · 15 min away</small></label>
    </section>
    <section class="form-card tv-access-card">
      <div class="form-card-heading"><div class="form-icon lavender">▣</div><div><h2>This property's TV link</h2><p>Each home gets its own guest screen. Open this link on its TV or streaming device.</p></div></div>
      <div class="tv-link-row"><input class="tv-link-input" type="text" readonly value="${escapeHtml(propertyGuestUrl())}" aria-label="Guest TV URL" /><button class="button button-light" data-action="copy-tv-link">Copy link</button></div>
      <p class="tv-link-help">Keep your host computer running on the same trusted Wi-Fi. If this link says localhost, open StayHalo using the computer's local IP first, then copy the link again.</p>
      ${store.properties.length > 1 ? `<button class="delete-property-button" data-action="delete-property" ${isEditingLocked() ? "disabled" : ""}>Delete this property</button>` : ""}
    </section>`;
}

function renderCalendars() {
  return `
    <div class="page-heading"><div><div class="eyebrow">LESS TYPING, FEWER MISTAKES</div><h1>Bring your <em>calendar.</em></h1><p class="muted">Connect supported Airbnb, Booking.com, Agoda and Vrbo feeds, or import an .ics file.</p></div><span class="free-badge">FREE · NO CONNECTOR</span></div>
    <section class="form-card feeds-card">
      <div class="form-card-heading"><div class="form-icon mint">↻</div><div><h2>Connect booking calendars</h2><p>Keep multiple platform calendars attached to this property.</p></div></div>
      <form class="calendar-feed-form" data-feed-form>
        <label class="field"><span>Platform</span><select name="platform" ${!apiConnected || isEditingLocked() ? "disabled" : ""}><option>Booking.com</option><option>Airbnb</option><option>Agoda</option><option>Vrbo</option><option>Other</option></select></label>
        <label class="field"><span>Label (optional)</span><input name="feedName" maxlength="80" placeholder="e.g. Main booking calendar" ${!apiConnected || isEditingLocked() ? "disabled" : ""} /></label>
        <label class="field field-full"><span>HTTPS iCalendar export URL</span><input name="feedUrl" type="url" autocomplete="off" spellcheck="false" placeholder="Paste the platform's private .ics export link" required ${!apiConnected || isEditingLocked() ? "disabled" : ""} /><small>Calendar URLs can contain private access tokens. They are kept in the host server's private data folder and never sent to the TV screen.</small></label>
        <div class="feed-form-actions"><button class="button button-dark" type="submit" ${!apiConnected || isEditingLocked() ? "disabled" : ""}>Connect calendar</button><span>Syncs this property only. Other flats have separate feeds.</span></div>
        <div class="import-feedback" data-feed-feedback aria-live="polite"></div>
      </form>
      <div class="feed-list-heading"><b>Connected feeds</b><button class="text-button" data-action="sync-calendars" ${!apiConnected || isEditingLocked() ? "disabled" : ""}>Sync now ↻</button></div>
      <div class="feed-list" data-feed-list aria-live="polite"><span class="feed-empty">${apiConnected ? "Loading calendar feeds…" : "Start the host server and unlock editing to connect a live feed."}</span></div>
      <div class="calendar-security-note"><b>Calendar link privacy:</b> Only HTTPS iCalendar exports from supported platform hosts are accepted. An Airbnb <code>/multicalendar/</code> page is not an export link; use the listing calendar's <b>Export calendar</b> URL instead.</div>
    </section>
    <section class="calendar-callout"><div class="calendar-art">▤</div><div><span class="eyebrow">A PRIVATE, SIMPLE IMPORT</span><h2>Import an .ics file</h2><p>Use a downloaded calendar file if your platform does not provide a supported live URL. We’ll use its next upcoming stay to fill this property's guest and date fields.</p></div></section>
    <section class="form-card import-card">
      <div class="form-card-heading"><div class="form-icon lavender">↑</div><div><h2>Choose your calendar file</h2><p>No login or calendar link is needed.</p></div></div>
      <div class="form-grid">${inputField("Calendar source", "property.source", data.property.source)}</div>
      <label class="upload-zone" for="ics-file"><span class="upload-icon">↑</span><b>Choose an .ics file</b><small>Calendar export · .ics</small><input id="ics-file" type="file" accept=".ics,text/calendar" ${isEditingLocked() ? "disabled" : ""} /></label>
      <div class="import-feedback" data-import-feedback aria-live="polite"></div>
      <details class="instructions"><summary>Where to find a calendar export</summary><div><p><b>Airbnb:</b> Calendar → Availability → Connect calendars → Export calendar.</p><p><b>Booking.com:</b> Extranet → Rates & Availability → Calendar sync.</p><p><b>Agoda:</b> YCS → Rates & Availability → Calendar sync.</p><p>Menu names may vary. Direct feeds use the platform's export link; downloaded calendar files remain available as a private, manual fallback.</p></div></details>
    </section>
    <section class="helper-card"><span class="helper-icon">⌁</span><div><b>Want to enter a booking yourself?</b><p>Set the guest name, check-in and check-out in a few seconds.</p></div><button class="text-button" data-route="arrival">Edit stay details →</button></section>
    <section class="privacy-note import-privacy"><span>◉</span><span><b>Private by design.</b> Calendar files are read in your browser and are not uploaded anywhere.</span></section>`;
}

function wifiPayload() {
  if (data.property.qrMode === "link") return data.property.guestLink.trim();
  const escapeWifi = (value) => value.replace(/([\\;,:"])/g, "\\$1");
  return `WIFI:T:WPA;S:${escapeWifi(data.property.wifiName)};P:${escapeWifi(data.property.wifiPassword)};;`;
}

async function renderQr() {
  const image = document.querySelector("[data-qr]");
  if (!image) return;
  const payload = wifiPayload();
  if (!payload || (data.property.qrMode === "link" && !/^https?:\/\//i.test(payload))) {
    image.removeAttribute("src");
    image.alt = "Enter a valid link to create a QR code";
    return;
  }
  try {
    image.src = await QRCode.toDataURL(payload, { width: 180, margin: 1, color: { dark: "#202725", light: "#ffffff" } });
  } catch (error) {
    console.error("Could not generate the guest QR code.", error);
    showToast("Could not generate a QR code. Check the Wi-Fi details or guest link.", true);
  }
}

function guestDateLine() {
  return `${displayDate(data.guest.checkInDate)} — ${displayDate(data.guest.checkOutDate)}`;
}

function guestSlideContent(index) {
  const property = data.property;
  if (index === 1) {
    return `<div class="guest-slide guest-slide-guide"><div class="guest-overline">MAKE YOURSELF AT HOME</div><h1>The little<br/><em>things to know.</em></h1><div class="guest-guide-grid">
      ${property.announcement ? `<div class="guest-announcement"><span class="tile-overline">A FRESH NOTE FROM YOUR HOST</span><p>${escapeHtml(property.announcement)}</p></div>` : ""}
      <div class="guest-info-tile"><span class="tile-icon">⌂</span><span class="tile-overline">CHECK-IN</span><b>${escapeHtml(property.checkIn)}</b><small>${escapeHtml(displayDate(data.guest.checkInDate, { weekday: "long", month: "long", day: "numeric" }))}</small></div>
      <div class="guest-info-tile"><span class="tile-icon">↙</span><span class="tile-overline">CHECK-OUT</span><b>${escapeHtml(property.checkOut)}</b><small>${escapeHtml(displayDate(data.guest.checkOutDate, { weekday: "long", month: "long", day: "numeric" }))}</small></div>
      <div class="guest-info-tile rules-tile"><span class="tile-icon">≡</span><span class="tile-overline">A NOTE FROM YOUR HOST</span><p>${escapeHtml(property.rules)}</p></div>
    </div><div class="guest-footer-line"><span>Questions? Call your host</span><b>${escapeHtml(property.contact)}</b><span class="emergency-line">Emergency: ${escapeHtml(property.emergency)}</span></div></div>`;
  }
  if (index === 2) {
    const guide = (property.guide || []).filter((place) => place.title || place.detail);
    return `<div class="guest-slide guest-slide-local"><div class="guest-overline">A FEW LOCAL FAVOURITES</div><h1>See the place<br/><em>like a local.</em></h1><div class="local-grid">${guide.length ? guide.map((place, item) => `<article class="local-card"><span class="local-index">0${item + 1}</span><h2>${escapeHtml(place.title)}</h2><p>${escapeHtml(place.detail)}</p><span class="local-arrow">↗</span></article>`).join("") : `<article class="local-card"><h2>Local tips are on their way.</h2><p>Your host can add favourites in Property guide.</p></article>`}</div><p class="local-address">${escapeHtml(property.address)}</p></div>`;
  }
  const qrText = property.qrMode === "link" ? "Scan for your digital house guide" : "Scan to connect to Wi-Fi";
  return `<div class="guest-slide guest-slide-welcome">
    <div class="guest-welcome-copy"><div class="guest-overline"><span class="live-dot"></span> YOUR HOME FOR THE NEXT FEW DAYS</div>
      <h1>Welcome,<br/><em>${escapeHtml(property.showGuestName ? data.guest.name.trim().split(/\s+/)[0] || "friend" : "friend")}.</em></h1>
      <p class="welcome-note">${escapeHtml(property.welcomeMessage)}</p>
      <div class="stay-dates"><span class="date-icon">▦</span><span><small>YOUR STAY</small><b>${escapeHtml(guestDateLine())}</b></span></div>
      <div class="welcome-address"><span>⌖</span> ${escapeHtml(property.address)}</div>
    </div>
    <aside class="guest-connect-card"><div class="connect-card-top"><span class="connect-icon">⌁</span><span class="connect-status">READY TO CONNECT</span></div>
      <h2>${property.qrMode === "link" ? "Everything you need, in a scan." : "Settle in, get connected."}</h2>
      <p>${escapeHtml(qrText)}</p>
      <div class="guest-qr-frame"><img data-guest-qr alt="${escapeHtml(qrText)}" /></div>
      ${property.qrMode === "wifi" ? `<div class="wifi-credentials"><small>NETWORK</small><b>${escapeHtml(property.wifiName)}</b></div>` : ""}
    </aside>
    <div class="guest-bloom bloom-one"></div><div class="guest-bloom bloom-two"></div>
  </div>`;
}

function renderGuest() {
  if (guestPropertyUnavailable) {
    app.innerHTML = `<main class="guest-screen guest-unavailable"><div><span class="guest-unavailable-mark">⌂</span><h1>This welcome screen<br/>is no longer available.</h1><p>Please contact your host for assistance.</p></div></main>`;
    return;
  }
  const property = data.property;
  app.innerHTML = `<main class="guest-screen theme-${escapeHtml(property.theme)}">
    <div class="guest-background-layer ${guestBackgroundLayer === 0 ? "is-visible" : ""}" data-background-layer="0" style="background-image: url('${guestBackgrounds[guestBackgroundIndex]}')" aria-hidden="true"></div>
    <div class="guest-background-layer ${guestBackgroundLayer === 1 ? "is-visible" : ""}" data-background-layer="1" style="background-image: url('${guestBackgrounds[guestBackgroundIndex]}')" aria-hidden="true"></div>
    <div class="guest-topbar"><div class="guest-brand">${brandMark}${escapeHtml(property.name)}</div><div class="guest-meta">${apiConnected ? '<span class="guest-sync" data-guest-sync>LIVE · HOST</span>' : '<span class="guest-sync" data-guest-sync>THIS DEVICE</span>'}<div class="guest-clock" data-clock></div></div></div>
    <section class="guest-stage">${guestSlideContent(guestSlide)}</section>
    <div class="guest-controls"><button class="guest-control" data-action="previous-slide" aria-label="Previous slide">←</button><div class="slide-dots">${[0, 1, 2].map((item) => `<button class="slide-dot ${guestSlide === item ? "selected" : ""}" data-slide="${item}" aria-label="Show slide ${item + 1}"></button>`).join("")}</div><span class="slide-label">${["WELCOME", "THE HOUSE", "AROUND HERE"][guestSlide]}</span><button class="guest-control" data-action="next-slide" aria-label="Next slide">→</button><button class="leave-guest" data-action="close-guest">Exit TV view <span>Esc</span></button></div>
  </main>`;
  renderGuestQr();
  updateClock();
}

async function renderGuestQr() {
  const image = document.querySelector("[data-guest-qr]");
  if (!image) return;
  const payload = wifiPayload();
  if (!payload || (data.property.qrMode === "link" && !/^https?:\/\//i.test(payload))) {
    image.alt = "The host has not added a valid guest link yet";
    return;
  }
  try {
    image.src = await QRCode.toDataURL(payload, { width: 240, margin: 1, color: { dark: "#202725", light: "#ffffff" } });
  } catch (error) {
    console.error("Could not generate the guest QR code.", error);
    showToast("Could not generate the guest QR code.", true);
  }
}

function updateClock() {
  const clock = document.querySelector("[data-clock]");
  if (clock) clock.textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" }).format(new Date());
}

async function refreshGuestState() {
  const requestedPropertyId = new URLSearchParams(location.search).get("propertyId");
  if (!requestedPropertyId) return;
  try {
    const response = await fetch(`/api/guest-state?propertyId=${encodeURIComponent(requestedPropertyId)}`, { cache: "no-store" });
    if (response.status === 404) {
      guestPropertyUnavailable = true;
      renderGuest();
      return;
    }
    if (!response.ok) throw new Error(`Host refresh failed (${response.status}).`);
    const result = await response.json();
    apiConnected = true;
    const status = document.querySelector("[data-guest-sync]");
    if (status) status.textContent = "LIVE · HOST";
    const latest = mergeStore({ properties: [{ id: requestedPropertyId, ...result }] });
    guestPropertyUnavailable = false;
    if (JSON.stringify(latest) !== JSON.stringify(store)) {
      store = latest;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
      } catch (error) {
        console.error("Could not cache the latest host settings on this device.", error);
      }
      if (screen === "guest") renderGuest();
    }
  } catch (error) {
    console.error("Could not refresh the shared StayHalo guest guide.", error);
    const status = document.querySelector("[data-guest-sync]");
    if (status) status.textContent = "OFFLINE · SAVED";
  }
}

function setRoute(next) {
  route = next;
  renderAdmin();
  window.scrollTo(0, 0);
}

function setGuestSlide(next) {
  guestSlide = (next + 3) % 3;
  renderGuest();
}

function toGuestView() {
  screen = "guest";
  guestSlide = 0;
  const url = new URL(location.href);
  url.searchParams.set("view", "guest");
  url.searchParams.set("propertyId", store.activePropertyId);
  history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
  renderGuest();
  startGuestBackgroundRotation();
}

function fromGuestView() {
  screen = "admin";
  guestPropertyUnavailable = false;
  const url = new URL(location.href);
  url.searchParams.delete("view");
  url.searchParams.delete("propertyId");
  history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
  route = "overview";
  renderAdmin();
}

function handleInput(event) {
  const target = event.target;
  const path = target.dataset.path;
  if (!path) return;
  if (isEditingLocked()) {
    showToast("Unlock host editing with your PIN to change guest details.", true);
    return;
  }
  if (path === "property.guideText") {
    data.property.guide = target.value.split(/\n/).map((line) => {
      const [title, ...rest] = line.split("—");
      return { title: title.trim(), detail: rest.join("—").trim() };
    }).filter((place) => place.title || place.detail);
  } else {
    setPath(data, path, path === "property.showGuestName" ? target.value === "true" : target.value);
  }
  saveData();
  if (path === "property.qrMode" || path === "property.wifiName" || path === "property.wifiPassword" || path === "property.guestLink") renderQr();
  if (path === "property.qrMode") renderAdmin();
}

function renderCalendarFeedList() {
  const list = document.querySelector("[data-feed-list]");
  if (!list) return;
  if (!calendarFeeds.length) {
    list.innerHTML = `<span class="feed-empty">No live feeds connected to ${escapeHtml(data.property.name)} yet.</span>`;
    return;
  }
  list.innerHTML = calendarFeeds.map((feed) => `
    <article class="calendar-feed-row">
      <span class="feed-icon">▤</span>
      <div class="feed-details"><b>${escapeHtml(feed.name)}</b><small>${escapeHtml(feed.platform)} · ${feed.lastSyncedAt ? `Last checked ${escapeHtml(new Date(feed.lastSyncedAt).toLocaleString())}` : "Not synced yet"}</small></div>
      <span class="feed-status ${feed.lastStatus === "Connected" ? "feed-status-ok" : "feed-status-warning"}">${escapeHtml(feed.lastStatus)}</span>
      ${feed.lastError ? `<small class="feed-error">${escapeHtml(feed.lastError)}</small>` : ""}
      <button class="feed-remove" data-action="delete-calendar-feed" data-feed-id="${escapeHtml(feed.id)}" aria-label="Remove ${escapeHtml(feed.name)}">×</button>
    </article>`).join("");
}

async function loadCalendarFeeds() {
  const list = document.querySelector("[data-feed-list]");
  if (!list) return;
  if (!apiConnected) {
    list.innerHTML = '<span class="feed-empty">Start the host server and unlock editing to connect a live feed.</span>';
    return;
  }
  if (isEditingLocked()) {
    list.innerHTML = '<span class="feed-empty">Unlock host editing to view or manage calendar feeds.</span>';
    return;
  }
  try {
    const response = await fetch(`/api/feeds?propertyId=${encodeURIComponent(store.activePropertyId)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      cache: "no-store"
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load calendar feeds.");
    calendarFeeds = result.feeds;
    renderCalendarFeedList();
  } catch (error) {
    console.error("Could not load StayHalo calendar feeds.", error);
    list.innerHTML = `<span class="feed-empty feed-error">${escapeHtml(error.message || "Calendar feeds could not be loaded.")}</span>`;
  }
}

async function refreshHostStore() {
  const response = await fetch("/api/state", {
    headers: { Authorization: `Bearer ${adminToken}` },
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`Could not refresh host properties (${response.status}).`);
  const result = await response.json();
  if (result.state) store = mergeStore(result.state);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

async function addCalendarFeed(event) {
  event.preventDefault();
  if (isEditingLocked() || !apiConnected) return;
  const form = event.target;
  const fields = new FormData(form);
  const platform = fields.get("platform");
  const url = fields.get("feedUrl")?.trim();
  const feedback = form.querySelector("[data-feed-feedback]");
  if (platform === "Airbnb" && /\/multicalendar\//i.test(url)) {
    feedback.className = "import-feedback import-error";
    feedback.textContent = "That is the Airbnb calendar page, not an iCalendar export. In the listing calendar, choose Availability → Sync calendars → Export calendar, then use its .ics link.";
    return;
  }
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = "Connecting…";
  feedback.className = "import-feedback";
  feedback.textContent = "";
  try {
    const response = await fetch("/api/feeds", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        propertyId: store.activePropertyId,
        platform,
        name: fields.get("feedName")?.trim() || platform,
        url
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Calendar feed could not be connected.");
    form.reset();
    feedback.className = "import-feedback import-success";
    feedback.textContent = result.message;
    await refreshHostStore();
    renderAdmin();
    showToast(result.updated ? "Calendar connected and next stay imported." : "Calendar saved. Check its status below.");
  } catch (error) {
    feedback.className = "import-feedback import-error";
    feedback.textContent = error.message || "Calendar feed could not be connected.";
  } finally {
    const currentButton = document.querySelector('[data-feed-form] button[type="submit"]');
    if (currentButton) {
      currentButton.disabled = false;
      currentButton.textContent = "Connect calendar";
    }
  }
}

async function syncCalendarFeeds() {
  if (isEditingLocked() || !apiConnected) return;
  const button = document.querySelector('[data-action="sync-calendars"]');
  if (button) {
    button.disabled = true;
    button.textContent = "Syncing…";
  }
  try {
    const response = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ propertyId: store.activePropertyId })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Calendar sync failed.");
    await refreshHostStore();
    renderAdmin();
    showToast(result.updated ? "The next stay is up to date." : "Feeds checked; no upcoming reservation was found.");
  } catch (error) {
    console.error("Could not sync StayHalo calendar feeds.", error);
    showToast(error.message || "Calendar sync failed.", true);
    if (button) {
      button.disabled = false;
      button.textContent = "Sync now ↻";
    }
  }
}

async function deleteCalendarFeed(feedId) {
  if (isEditingLocked() || !apiConnected) return;
  if (!window.confirm("Remove this calendar feed from the selected property?")) return;
  try {
    const response = await fetch("/api/feeds", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ propertyId: store.activePropertyId, feedId })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Calendar feed could not be removed.");
    calendarFeeds = result.feeds;
    renderCalendarFeedList();
    showToast("Calendar feed removed.");
  } catch (error) {
    console.error("Could not remove the StayHalo calendar feed.", error);
    showToast(error.message || "Calendar feed could not be removed.", true);
  }
}

async function importCalendar(file) {
  const feedback = document.querySelector("[data-import-feedback]");
  if (!file) return;
  try {
    const events = parseIcs(await file.text());
    const today = dateOffset(0);
    const nextStay = nextAvailableStay(events, today);
    if (!nextStay) throw new Error("No reservation dates were found. Make sure this is a valid .ics calendar export.");
    data.guest.name = guestNameFromSummary(nextStay.summary) || "Guest";
    data.guest.checkInDate = nextStay.start;
    data.guest.checkOutDate = nextStay.end;
    saveData();
    feedback.className = "import-feedback import-success";
    feedback.textContent = `Imported ${events.length} calendar event${events.length === 1 ? "" : "s"}. The next upcoming stay (${displayDate(nextStay.start)} – ${displayDate(nextStay.end)}) is ready to review.`;
    showToast("Calendar imported. Review the stay details.");
  } catch (error) {
    feedback.className = "import-feedback import-error";
    feedback.textContent = error.message || "Could not read this calendar file.";
  }
}

function exportSettings() {
  const blob = new Blob([JSON.stringify(store, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `stayhalo-${(data.property.name || "settings").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast("Backup downloaded.");
}

function showUnlockForm() {
  if (document.querySelector(".modal-backdrop")) return;
  app.insertAdjacentHTML("beforeend", `<div class="modal-backdrop"><form class="unlock-modal" data-login-form>
    <button class="modal-close" type="button" data-action="close-modal" aria-label="Close">×</button>
    <span class="form-icon mint">⌁</span><h2>Host access</h2>
    <p>Enter the host PIN shown in the StayHalo server terminal.</p>
    <label class="field"><span>Host PIN</span><input name="pin" type="password" inputmode="numeric" autocomplete="current-password" required autofocus /></label>
    <div class="login-error" data-login-error role="alert"></div>
    <button class="button button-dark modal-submit" type="submit">Unlock editing</button>
  </form></div>`);
  document.querySelector("[data-login-form] input")?.focus();
}

function showAddPropertyForm() {
  if (isEditingLocked()) {
    showToast("Unlock host editing before adding a property.", true);
    return;
  }
  app.insertAdjacentHTML("beforeend", `<div class="modal-backdrop"><form class="unlock-modal" data-add-property-form>
    <button class="modal-close" type="button" data-action="close-modal" aria-label="Close">×</button>
    <span class="form-icon peach">⌂</span><h2>Add a property</h2>
    <p>Create a separate guest guide, booking and Wi-Fi setup for each flat or home.</p>
    <label class="field"><span>Property name</span><input name="propertyName" maxlength="80" placeholder="e.g. Seaview Flat 2" required autofocus /></label>
    <div class="login-error" data-form-error role="alert"></div>
    <button class="button button-dark modal-submit" type="submit">Create property</button>
  </form></div>`);
  document.querySelector("[data-add-property-form] input")?.focus();
}

function addProperty(event) {
  event.preventDefault();
  if (isEditingLocked()) return;
  const form = event.target;
  const name = new FormData(form).get("propertyName")?.trim();
  const errorLabel = form.querySelector("[data-form-error]");
  if (!name) {
    errorLabel.textContent = "Enter a name for this property.";
    return;
  }
  store.properties.push(createProperty(name));
  store.activePropertyId = store.properties[store.properties.length - 1].id;
  route = "overview";
  document.querySelector(".modal-backdrop")?.remove();
  saveData();
  renderAdmin();
  showToast(`${name} added. Add its Wi-Fi and guest details next.`);
}

function showDeletePropertyForm() {
  if (isEditingLocked()) {
    showToast("Unlock host editing before deleting a property.", true);
    return;
  }
  if (store.properties.length < 2) return;
  app.insertAdjacentHTML("beforeend", `<div class="modal-backdrop"><form class="unlock-modal" data-delete-property-form>
    <button class="modal-close" type="button" data-action="close-modal" aria-label="Close">×</button>
    <span class="form-icon peach">⌂</span><h2>Delete this property?</h2>
    <p><b>${escapeHtml(data.property.name)}</b>, its guest stay, Wi-Fi settings and guide will be removed from this host.</p>
    <div class="login-error" data-form-error role="alert"></div>
    <button class="button button-danger modal-submit" type="submit">Delete property</button>
  </form></div>`);
}

function deleteProperty(event) {
  event.preventDefault();
  if (isEditingLocked() || store.properties.length < 2) return;
  const deletedName = data.property.name;
  store.properties = store.properties.filter((record) => record.id !== store.activePropertyId);
  store.activePropertyId = store.properties[0].id;
  route = "overview";
  document.querySelector(".modal-backdrop")?.remove();
  saveData();
  renderAdmin();
  showToast(`${deletedName} deleted.`);
}

async function copyPropertyTvLink() {
  try {
    await navigator.clipboard.writeText(propertyGuestUrl());
    showToast("TV link copied.");
  } catch (error) {
    console.error("Could not copy the TV link.", error);
    showToast("Copy is unavailable here. Select and copy the TV link instead.", true);
  }
}

async function unlockHost(event) {
  event.preventDefault();
  const form = event.target;
  const pin = new FormData(form).get("pin");
  const errorLabel = form.querySelector("[data-login-error]");
  try {
    const response = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not unlock host editing.");
    adminToken = result.token;
    sessionStorage.setItem("stayhalo-admin-token", adminToken);
    const stateResponse = await fetch("/api/state", {
      headers: { Authorization: `Bearer ${adminToken}` },
      cache: "no-store"
    });
    const savedState = await stateResponse.json();
    if (!stateResponse.ok) throw new Error(savedState.error || "Could not load the host workspace.");
    apiConnected = true;
    if (savedState.state) {
      store = mergeStore(savedState.state);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    }
    document.querySelector(".modal-backdrop")?.remove();
    renderAdmin();
    if (!savedState.state) await saveToHost();
    showToast("Host editing unlocked. Changes sync to the TV.");
  } catch (error) {
    adminToken = "";
    sessionStorage.removeItem("stayhalo-admin-token");
    errorLabel.textContent = error.message || "Could not reach the host server.";
  }
}

async function lockHost() {
  if (!adminToken) return;
  try {
    const response = await fetch("/api/auth", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not lock host editing.");
    adminToken = "";
    sessionStorage.removeItem("stayhalo-admin-token");
    renderAdmin();
    showToast("Host editing locked.");
  } catch (error) {
    console.error("Could not lock the StayHalo host session.", error);
    showToast(error.message || "Could not lock host editing.", true);
  }
}

function handleClick(event) {
  const routeTarget = event.target.closest("[data-route]");
  if (routeTarget) {
    event.preventDefault();
    setRoute(routeTarget.dataset.route);
    return;
  }
  const slideTarget = event.target.closest("[data-slide]");
  if (slideTarget) {
    setGuestSlide(Number(slideTarget.dataset.slide));
    return;
  }
  const actionTarget = event.target.closest("[data-action]");
  if (!actionTarget) return;
  switch (actionTarget.dataset.action) {
    case "open-guest": toGuestView(); break;
    case "close-guest": fromGuestView(); break;
    case "previous-slide": setGuestSlide(guestSlide - 1); break;
    case "next-slide": setGuestSlide(guestSlide + 1); break;
    case "export": exportSettings(); break;
    case "unlock": showUnlockForm(); break;
    case "lock": lockHost(); break;
    case "add-property": showAddPropertyForm(); break;
    case "delete-property": showDeletePropertyForm(); break;
    case "copy-tv-link": copyPropertyTvLink(); break;
    case "sync-calendars": syncCalendarFeeds(); break;
    case "delete-calendar-feed": deleteCalendarFeed(actionTarget.dataset.feedId); break;
    case "close-modal": document.querySelector(".modal-backdrop")?.remove(); break;
  }
}

app.addEventListener("input", handleInput);
app.addEventListener("submit", (event) => {
  if (event.target.matches("[data-login-form]")) unlockHost(event);
  else if (event.target.matches("[data-add-property-form]")) addProperty(event);
  else if (event.target.matches("[data-delete-property-form]")) deleteProperty(event);
  else if (event.target.matches("[data-feed-form]")) addCalendarFeed(event);
});
app.addEventListener("change", (event) => {
  if (event.target.matches("[data-property-picker]")) {
    selectProperty(event.target.value);
  } else if (event.target.matches("#ics-file")) {
    if (isEditingLocked()) showToast("Unlock host editing before importing a calendar.", true);
    else importCalendar(event.target.files[0]);
  }
  else handleInput(event);
});
app.addEventListener("click", handleClick);

document.addEventListener("keydown", (event) => {
  if (screen !== "guest") return;
  if (event.key === "Escape" || event.key === "Backspace") {
    event.preventDefault();
    fromGuestView();
  } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    event.preventDefault();
    setGuestSlide(guestSlide + 1);
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    event.preventDefault();
    setGuestSlide(guestSlide - 1);
  }
});

setInterval(() => {
  if (screen === "guest") updateClock();
}, 30000);

setInterval(() => {
  if (screen === "guest" && apiConnected) refreshGuestState();
}, 30000);

async function initialize() {
  const parameters = new URLSearchParams(location.search);
  const requestedPropertyId = parameters.get("propertyId");
  const isGuestView = parameters.get("view") === "guest";
  if (isGuestView) {
    screen = "guest";
    try {
      const response = await fetch(`/api/guest-state?propertyId=${encodeURIComponent(requestedPropertyId || "")}`, { cache: "no-store" });
      apiConnected = true;
      if (response.status === 404) {
        guestPropertyUnavailable = true;
      } else {
        if (!response.ok) throw new Error(`Guest view request failed (${response.status}).`);
        const result = await response.json();
        store = mergeStore({ properties: [{ id: requestedPropertyId, ...result }] });
        store.activePropertyId = requestedPropertyId;
        guestPropertyUnavailable = false;
      }
    } catch (error) {
      apiConnected = false;
      console.info("StayHalo is using this device's saved guest view.", error);
      const localRecord = store.properties.find((record) => record.id === requestedPropertyId);
      guestPropertyUnavailable = Boolean(requestedPropertyId && !localRecord);
      if (localRecord) store = { properties: [localRecord], activePropertyId: requestedPropertyId };
    }
  } else {
    try {
      if (adminToken) {
        const response = await fetch("/api/state", {
          headers: { Authorization: `Bearer ${adminToken}` },
          cache: "no-store"
        });
        apiConnected = true;
        if (response.status === 401) {
          adminToken = "";
          sessionStorage.removeItem("stayhalo-admin-token");
        } else {
          if (!response.ok) throw new Error(`Host state request failed (${response.status}).`);
          const result = await response.json();
          if (result.state) store = mergeStore(result.state);
        }
      } else {
        const response = await fetch("/api/health", { cache: "no-store" });
        if (!response.ok) throw new Error(`Host state request failed (${response.status}).`);
        apiConnected = true;
      }
    } catch (error) {
      console.info("StayHalo is running locally without its shared host server.", error);
    }
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (error) {
    console.error("Could not cache StayHalo settings on this device.", error);
  }
  if (isGuestView) {
    renderGuest();
    startGuestBackgroundRotation();
  } else {
    renderAdmin();
  }
}

function startGuestBackgroundRotation() {
  clearInterval(guestBackgroundTimer);
  if (!guestBackgroundPreload) {
    guestBackgroundPreload = Promise.all(guestBackgrounds.map((source) => new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(source);
      image.onerror = () => resolve(null);
      image.src = source;
      if (image.complete && image.naturalWidth) resolve(source);
    })));
  }
  guestBackgroundPreload.then((loadedBackgrounds) => {
    const available = loadedBackgrounds.filter(Boolean);
    if (available.length < 2) return;
    guestBackgroundTimer = setInterval(() => {
      const currentAvailableIndex = available.indexOf(guestBackgrounds[guestBackgroundIndex]);
      const source = available[(currentAvailableIndex + 1) % available.length];
      const nextLayer = 1 - guestBackgroundLayer;
      const incoming = document.querySelector(`[data-background-layer="${nextLayer}"]`);
      const outgoing = document.querySelector(`[data-background-layer="${guestBackgroundLayer}"]`);
      if (!incoming || !outgoing) return;
      incoming.style.backgroundImage = `url('${source}')`;
      void incoming.offsetWidth;
      incoming.classList.add("is-visible");
      outgoing.classList.remove("is-visible");
      guestBackgroundIndex = guestBackgrounds.indexOf(source);
      guestBackgroundLayer = nextLayer;
    }, 30000);
  });
}

let rotateTimer;
function scheduleSlideRotation() {
  clearInterval(rotateTimer);
  rotateTimer = setInterval(() => {
    if (screen === "guest") setGuestSlide(guestSlide + 1);
  }, 18000);
}

const originalSetGuestSlide = setGuestSlide;
setGuestSlide = (next) => {
  originalSetGuestSlide(next);
  scheduleSlideRotation();
};

const originalToGuestView = toGuestView;
toGuestView = () => {
  originalToGuestView();
  scheduleSlideRotation();
};

initialize();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("/service-worker.js").catch((error) => {
    console.error("StayHalo offline support could not be enabled.", error);
  });
}
