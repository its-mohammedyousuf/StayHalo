import QRCode from "qrcode";
import { guestNameFromSummary, nextAvailableStay, parseIcs } from "../calendar-utils.js";
import { cloudRowToRecord, cloudRowsToStore, isUnclaimedLocalWorkspace, recordToCloudRow } from "./cloud-data.js";
import { cloudConfigurationState, supabase } from "./cloud-client.js";
import { BRAND } from "./branding.js";
import { normalizeInternationalPhone } from "./phone.js";
import "./styles.css";

const STORAGE_KEY = "stayhalo-data-v2";
const LEGACY_STORAGE_KEY = "stayhalo-data-v1";
const CLOUD_ACCOUNT_KEY = "stayhalo-cloud-account-id";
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
    welcomeMessage: BRAND.defaultWelcomeMessage,
    announcement: "",
    qrMode: "wifi",
    guestLink: "",
    source: "Manual",
    theme: BRAND.defaultGuestTheme,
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

const brandMark = `<span class="brand-mark" aria-hidden="true">${BRAND.logoPath
  ? `<img src="${BRAND.logoPath}" alt="" />`
  : "⌂"}</span>`;
const supportPhoneHref = `tel:${BRAND.supportPhone.replace(/[^\d+]/g, "")}`;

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
      legacyId: typeof record.legacyId === "string" ? record.legacyId : null,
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
    console.error("Could not load saved Elora Stay settings.", error);
    return createDefaultStore();
  }
}

async function loadCloudRecords() {
  const { data: records, error } = await supabase
    .from("properties")
    .select("id,legacy_id,name,settings,guest")
    .order("created_at", { ascending: true });
  if (error) throw error;
  return records || [];
}

async function saveCloudRecord(record) {
  const conflictTarget = record.legacyId ? "owner_id,legacy_id" : "id";
  const { error } = await supabase
    .from("properties")
    .upsert(recordToCloudRow(record, cloudUser.id), { onConflict: conflictTarget });
  if (error) throw error;
}

async function deleteCloudRecord(propertyId) {
  const { error } = await supabase.from("properties").delete().eq("id", propertyId);
  if (error) throw error;
}

async function loadCloudGuest(token) {
  if (!token) return null;
  const { data: guestView, error } = await supabase.rpc("get_guest_view", { p_token: token });
  if (error) throw error;
  return guestView;
}

async function createCloudTvToken(propertyId) {
  const { data: token, error } = await supabase.rpc("create_tv_access_token", { p_property_id: propertyId });
  if (error) throw error;
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error("The cloud service did not return a valid TV access token.");
  }
  sessionStorage.setItem(`stayhalo-tv-token:${propertyId}`, token);
  return token;
}

async function saveToHost() {
  if (cloudMode) {
    if (!cloudUser) return false;
    try {
      await saveCloudRecord(activeRecord());
      const status = document.querySelector("[data-save-status]");
      if (status) status.textContent = "Synced to cloud";
      return true;
    } catch (error) {
      console.error("Could not sync Elora Stay changes to the cloud.", error.message || error);
      const status = document.querySelector("[data-save-status]");
      if (status) status.textContent = "Cloud sync failed";
      showToast("Could not sync to your cloud account. The browser backup was kept.", true);
      return false;
    }
  }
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
      return false;
    }
    if (!response.ok) throw new Error(`Host save failed (${response.status}).`);
    const status = document.querySelector("[data-save-status]");
    if (status) status.textContent = "Synced to host";
    return true;
  } catch (error) {
    console.error("Could not sync settings to the Elora Stay host.", error);
    const status = document.querySelector("[data-save-status]");
    if (status) status.textContent = "Saved here · host offline";
    showToast("Changes are saved on this device but could not reach the host server.", true);
    return false;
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
const cloudMode = cloudConfigurationState === "configured";
let cloudUser = null;
let cloudProfile = null;
let cloudAuthMode = "signin";
let cloudResetPassword = false;
let pendingLocalImport = [];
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
if (cloudMode) {
  supabase.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") {
      cloudResetPassword = true;
      cloudAuthMode = "password-update";
      renderCloudAuth();
    } else if (event === "SIGNED_OUT" && screen !== "guest") {
      cloudUser = null;
      cloudProfile = null;
      renderCloudAuth();
    }
  });
}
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
  const id = cloudMode
    ? crypto.randomUUID()
    : `property-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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
    legacyId: null,
    property,
    guest: { name: "Guest", checkInDate: "", checkOutDate: "", bookingCode: "" }
  };
}

async function selectProperty(id) {
  if (!store.properties.some((record) => record.id === id)) return;
  if (cloudMode && saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!(await saveToHost())) {
      const picker = document.querySelector("[data-property-picker]");
      if (picker) picker.value = store.activePropertyId;
      return;
    }
  }
  store.activePropertyId = id;
  saveData();
  renderAdmin();
}

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (error) {
    console.error("Could not save Elora Stay settings.", error);
    showToast("Could not save changes. Check your browser storage settings.", true);
  }
  if (cloudUser || (apiConnected && adminToken)) {
    const status = document.querySelector("[data-save-status]");
    if (status) status.textContent = cloudMode ? "Saving to cloud…" : "Saving to host…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveToHost();
    }, 350);
  } else {
    updateSaveStatus();
  }
}

function updateSaveStatus() {
  const status = document.querySelector("[data-save-status]");
  if (!status) return;
  if (cloudMode) status.textContent = cloudUser ? "Synced to cloud" : "Sign in required";
  else status.textContent = apiConnected ? (adminToken ? "Synced to host" : "Host ready · locked") : "Saved on this device";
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
  return cloudMode ? !cloudUser : apiConnected && !adminToken;
}

function renderCloudSetupError(message) {
  app.innerHTML = `<main class="cloud-auth-shell"><section class="cloud-auth-card">
    <a class="brand cloud-auth-brand" href="${BRAND.websiteUrl}">${brandMark}<span>${BRAND.productName}</span></a>
    <div class="eyebrow">CLOUD SETUP REQUIRED</div>
    <h1>${BRAND.productName} cloud isn't ready.</h1>
    <p>${escapeHtml(message)}</p>
    <p>Follow the Supabase setup guide in the repository. The local PIN server is not used as a cloud fallback.</p>
    <p class="cloud-support-links">Support: <a href="${supportPhoneHref}">${BRAND.supportPhone}</a> · <a href="mailto:${BRAND.supportEmail}">${BRAND.supportEmail}</a></p>
    ${cloudUser ? `<button class="button button-light cloud-auth-submit" data-action="cloud-signout">Sign out</button>` : ""}
  </section></main>`;
}

function renderCloudAuth(message = "") {
  const title = cloudAuthMode === "signup" ? "Create your host account"
    : cloudAuthMode === "recovery" ? "Reset your password"
      : cloudAuthMode === "password-update" ? "Choose a new password"
        : "Welcome back";
  const description = cloudAuthMode === "signup" ? `Set up a secure ${BRAND.productName} workspace for your properties.`
    : cloudAuthMode === "recovery" ? "We'll email a password-reset link to your account."
      : cloudAuthMode === "password-update" ? `Save a new password for your ${BRAND.productName} account.`
        : "Sign in to manage your guest welcome screens.";
  const showEmail = cloudAuthMode !== "password-update";
  const showPassword = cloudAuthMode === "signin" || cloudAuthMode === "signup" || cloudAuthMode === "password-update";
  app.innerHTML = `<main class="cloud-auth-shell"><section class="cloud-auth-card">
    <a class="brand cloud-auth-brand" href="${BRAND.websiteUrl}">${brandMark}<span>${BRAND.productName}</span></a>
    <div class="eyebrow">YOUR ${BRAND.productName.toUpperCase()} WORKSPACE</div>
    <h1>${title}</h1><p>${description}</p>
    <form data-cloud-auth-form>
      ${cloudAuthMode === "signup" ? `<label class="field"><span>Full name</span><input name="fullName" type="text" autocomplete="name" maxlength="160" required /></label>
      <label class="field"><span>Phone number (optional)</span><input name="phone" type="tel" autocomplete="tel" placeholder="+91 87922 40757" maxlength="32" />
        <small>Used for account support and visible to authorized ${BRAND.productName} administrators; it is never shown on a guest TV screen.</small></label>` : ""}
      ${showEmail ? `<label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required maxlength="254" /></label>` : ""}
      ${showPassword ? `<label class="field"><span>Password</span><input name="password" type="password" autocomplete="${cloudAuthMode === "password-update" ? "new-password" : cloudAuthMode === "signup" ? "new-password" : "current-password"}" minlength="8" required /></label>` : ""}
      <div class="login-error" data-cloud-auth-error role="alert">${escapeHtml(message)}</div>
      <button class="button button-dark cloud-auth-submit" type="submit">${cloudAuthMode === "signup" ? "Create account" : cloudAuthMode === "recovery" ? "Send reset email" : cloudAuthMode === "password-update" ? "Save new password" : "Sign in"}</button>
    </form>
    ${cloudAuthMode === "signin" || cloudAuthMode === "signup"
      ? `<button class="button button-light cloud-google-button" data-action="cloud-google">Continue with Google</button>` : ""}
    <div class="cloud-auth-links">
      ${cloudAuthMode === "signin" ? `<button data-action="cloud-auth-mode" data-mode="recovery">Forgot password?</button><button data-action="cloud-auth-mode" data-mode="signup">Create an account</button>` : ""}
      ${cloudAuthMode === "signup" || cloudAuthMode === "recovery" ? `<button data-action="cloud-auth-mode" data-mode="signin">Back to sign in</button>` : ""}
    </div>
    <small>Cloud account and database setup are controlled by your ${BRAND.productName} deployment. Support: <a href="${supportPhoneHref}">${BRAND.supportPhone}</a> · <a href="mailto:${BRAND.supportEmail}">${BRAND.supportEmail}</a></small>
  </section></main>`;
}

function renderCloudImportChoice(localRecords, cloudRecordCount) {
  app.innerHTML = `<main class="cloud-auth-shell"><section class="cloud-auth-card cloud-import-card">
    <a class="brand cloud-auth-brand" href="${BRAND.websiteUrl}">${brandMark}<span>${BRAND.productName}</span></a>
    <div class="eyebrow">SAFE DATA MIGRATION</div>
    <h1>Choose which workspace to use.</h1>
    <p>Your cloud account has ${cloudRecordCount} ${cloudRecordCount === 1 ? "property" : "properties"} and this browser has ${localRecords.length} locally saved ${localRecords.length === 1 ? "property" : "properties"} that are not in that account.</p>
    <p>Import copies property, guest, and Wi-Fi details to your authenticated cloud account. The browser backup is retained. Calendar feed URLs on the local server need the separate migration script.</p>
    <button class="button button-dark cloud-auth-submit" data-action="cloud-import-local">Import local properties to cloud</button>
    <button class="button button-light cloud-auth-submit" data-action="cloud-keep-cloud">Download local backup & continue with cloud</button>
    <button class="text-button" data-action="cloud-signout">Sign out</button>
    <div class="login-error" data-cloud-import-error role="alert"></div>
  </section></main>`;
}

async function finishCloudWorkspace(records) {
  const loadedStore = cloudRowsToStore(records, store);
  if (loadedStore) {
    store = mergeStore(loadedStore);
  } else {
    store = createDefaultStore();
    store.properties[0].id = crypto.randomUUID();
    store.activePropertyId = store.properties[0].id;
    await saveCloudRecord(activeRecord());
  }
  apiConnected = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    localStorage.setItem(CLOUD_ACCOUNT_KEY, cloudUser.id);
  } catch (error) {
    console.error("Could not cache the cloud workspace in this browser.", error);
    showToast("Cloud data is available, but this browser could not save its local cache.", true);
  }
  renderAdmin();
}

async function startCloudWorkspace(session) {
  cloudUser = session.user;
  adminToken = "";
  const { data: profile, error: profileError } = await supabase
    .from("host_profiles")
    .select("id,full_name,phone_e164,created_at,updated_at")
    .eq("id", cloudUser.id)
    .single();
  if (profileError) throw profileError;
  cloudProfile = profile;
  const cloudRecords = await loadCloudRecords();
  const savedLocal = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
  const savedAccountId = localStorage.getItem(CLOUD_ACCOUNT_KEY);
  if (savedLocal && isUnclaimedLocalWorkspace(savedAccountId)) {
    let localStore;
    try {
      localStore = mergeStore(JSON.parse(savedLocal));
    } catch (error) {
      console.error("Could not inspect local Elora Stay data before cloud sign-in.", error);
      renderCloudSetupError("The saved browser backup could not be read. Export or repair that backup before continuing.");
      return;
    }
    const cloudLegacyIds = new Set(cloudRecords.flatMap((record) => [record.id, record.legacy_id].filter(Boolean)));
    const localRecords = localStore.properties.filter((record) =>
      !cloudLegacyIds.has(record.id) && !cloudLegacyIds.has(record.legacyId)
    );
    if (localRecords.length) {
      store = localStore;
      pendingLocalImport = localRecords;
      renderCloudImportChoice(localRecords, cloudRecords.length);
      return;
    }
  }
  pendingLocalImport = [];
  await finishCloudWorkspace(cloudRecords);
}

async function importBrowserProperties() {
  const errorLabel = document.querySelector("[data-cloud-import-error]");
  const localRecords = pendingLocalImport;
  try {
    for (const record of localRecords) {
      const localId = record.legacyId || record.id;
      const cloudRecord = {
        ...record,
        id: crypto.randomUUID(),
        legacyId: localId
      };
      await saveCloudRecord(cloudRecord);
    }
    const records = await loadCloudRecords();
    pendingLocalImport = [];
    await finishCloudWorkspace(records);
    showToast("Local properties copied to your cloud account.");
  } catch (error) {
    console.error("Could not import local properties to Elora Stay cloud.", error.message || error);
    if (errorLabel) errorLabel.textContent = "Import did not finish. Your local settings were kept; verify the database migration and retry.";
  }
}

async function continueWithCloudWorkspace() {
  exportSettings();
  try {
    const records = await loadCloudRecords();
    pendingLocalImport = [];
    await finishCloudWorkspace(records);
  } catch (error) {
    console.error("Could not load the cloud workspace.", error.message || error);
    renderCloudSetupError("Cloud workspace setup failed. Your local backup was downloaded; check the Supabase migration and sign-in configuration.");
  }
}

async function submitCloudAuth(event) {
  event.preventDefault();
  const form = event.target;
  const fields = new FormData(form);
  const email = String(fields.get("email") || "").trim();
  const password = String(fields.get("password") || "");
  const fullName = String(fields.get("fullName") || "").trim();
  const phoneInput = String(fields.get("phone") || "").trim();
  const errorLabel = form.querySelector("[data-cloud-auth-error]");
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    if (cloudAuthMode === "signin") {
      const { data: result, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await startCloudWorkspace(result.session);
    } else if (cloudAuthMode === "signup") {
      if (!fullName || fullName.length > 160) throw new Error("Enter your full name (up to 160 characters).");
      const phone = normalizeInternationalPhone(phoneInput);
      const { data: result, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: new URL("/app", location.origin).href,
          data: { full_name: fullName, phone_e164: phone }
        }
      });
      if (error) throw error;
      if (result.session) {
        await startCloudWorkspace(result.session);
      } else {
        cloudAuthMode = "signin";
        renderCloudAuth("Check your email to confirm the new account, then sign in.");
      }
    } else if (cloudAuthMode === "recovery") {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: new URL("/app", location.origin).href
      });
      if (error) throw error;
      cloudAuthMode = "signin";
      renderCloudAuth("If that account exists, a password-reset link has been sent.");
    } else if (cloudAuthMode === "password-update") {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      cloudResetPassword = false;
      cloudAuthMode = "signin";
      await supabase.auth.signOut();
      renderCloudAuth("Password updated. Sign in with your new password.");
    }
  } catch (error) {
    console.error("Elora Stay cloud authentication failed.", error.message || error);
    if (cloudUser) {
      renderCloudSetupError("Your account is signed in, but Elora Stay could not load its database. Confirm the migration and RLS setup.");
    } else if (errorLabel) {
      errorLabel.textContent = error.message || "Authentication failed. Try again.";
    }
  } finally {
    if (submit?.isConnected) submit.disabled = false;
  }
}

async function signInWithGoogle() {
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: new URL("/app", location.origin).href }
    });
    if (error) throw error;
  } catch (error) {
    console.error("Could not start Google sign-in.", error.message || error);
    renderCloudAuth(error.message || "Google sign-in could not be started.");
  }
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
  const saveLabel = cloudMode
    ? "Synced to cloud"
    : apiConnected ? (adminToken ? "Synced to host" : "Host ready · locked") : "Saved on this device";
  const accountAction = cloudMode
    ? `<button class="button button-light" data-action="cloud-signout">Sign out</button>`
    : apiConnected
      ? `<button class="button button-light" data-action="${adminToken ? "lock" : "unlock"}">${adminToken ? "Lock host editing" : "Unlock host editing"}</button>`
      : "";
  app.innerHTML = `
    <div class="admin-shell">
      <aside class="sidebar">
        <a class="brand" href="#" data-route="overview" aria-label="${BRAND.productName} home">
          ${brandMark}<span>${BRAND.productName}</span>
        </a>
        <div class="workspace-label">YOUR PROPERTIES · ${store.properties.length}</div>
        <div class="property-chip"><span class="property-avatar">${escapeHtml(data.property.name.charAt(0).toUpperCase())}</span><span><b>${escapeHtml(data.property.name)}</b><small>${store.properties.length} ${store.properties.length === 1 ? "property" : "properties"}</small></span></div>
        <nav class="main-nav" aria-label="Main navigation">
          ${navItem("overview", "▦", "Overview")}
          ${navItem("arrival", "↗", "Guest & stay")}
          ${navItem("property", "⌂", "Property guide")}
          ${navItem("calendars", "▤", "Calendar import")}
          ${cloudMode ? navItem("profile", "◎", "Account profile") : ""}
        </nav>
        <div class="sidebar-bottom">
          <div class="free-card"><span class="free-mark">⌂</span><b>Free, for every host.</b><p>No trial. No paid tier. Your guest guide is yours.</p></div>
          <div class="profile-chip"><span class="profile-avatar">${escapeHtml((cloudProfile?.full_name || "H").charAt(0).toUpperCase())}</span><span><b>${escapeHtml(cloudProfile?.full_name || "Host workspace")}</b><small>${cloudMode ? escapeHtml(cloudUser?.email || "Cloud account") : apiConnected ? "Private home server" : "Saved on this device"}</small></span><span class="more">···</span></div>
        </div>
      </aside>
      <main class="main-area">
        <header class="topbar">
          <div class="topbar-left">
            <div class="breadcrumb">Workspace <span>/</span> <b>${routeLabel(route)}</b></div>
            <label class="top-property-picker"><span>PROPERTY</span><select data-property-picker aria-label="Select property">${propertyOptions()}</select></label>
          </div>
          <div class="top-actions">
            <span class="save-indicator"><i></i><span data-save-status>${saveLabel}</span></span>
            <button class="button button-light" data-action="add-property" ${isEditingLocked() ? "disabled" : ""}>＋ Add property</button>
            ${accountAction}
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
  return ({ overview: "Overview", arrival: "Guest & stay", property: "Property guide", calendars: "Calendar import", profile: "Account profile" })[value];
}

function propertyGuestUrl(propertyId = store.activePropertyId) {
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("view", "guest");
  if (cloudMode || apiConnected) {
    const token = sessionStorage.getItem(`stayhalo-tv-token:${propertyId}`);
    if (token) url.searchParams.set("token", token);
    if (!cloudMode) url.searchParams.set("propertyId", propertyId);
  } else {
    url.searchParams.set("propertyId", propertyId);
  }
  return url.href;
}

function renderRoute() {
  if (route === "arrival") return renderArrival();
  if (route === "property") return renderProperty();
  if (route === "calendars") return renderCalendars();
  if (route === "profile" && cloudMode) return renderCloudProfile();
  return renderOverview();
}

function renderCloudProfile() {
  const confirmed = Boolean(cloudUser?.email_confirmed_at);
  return `<div class="page-heading"><div><div class="eyebrow">YOUR ACCOUNT</div><h1>Host <em>profile.</em></h1>
    <p class="muted">Your profile is private to your account and authorized ${BRAND.productName} administrators.</p></div></div>
    <section class="form-card">
      <div class="form-card-heading"><div class="form-icon lavender">◎</div><div><h2>Account details</h2><p>Name and phone are used for account support. They are not placed on guest screens.</p></div></div>
      <form data-cloud-profile-form>
        <div class="form-grid">
          <label class="field"><span>Full name</span><input name="fullName" type="text" maxlength="160" value="${escapeHtml(cloudProfile?.full_name || "")}" required /></label>
          <label class="field"><span>Phone number (optional)</span><input name="phone" type="tel" autocomplete="tel" placeholder="+91 87922 40757" maxlength="32" value="${escapeHtml(cloudProfile?.phone_e164 || "")}" />
            <small>Enter an international number with its + country code.</small></label>
          <label class="field"><span>Email</span><input type="email" value="${escapeHtml(cloudUser?.email || "")}" disabled /></label>
          <label class="field"><span>Account created</span><input value="${escapeHtml(formatAccountDate(cloudProfile?.created_at || cloudUser?.created_at))}" disabled /></label>
          <label class="field"><span>Email status</span><input value="${confirmed ? "Confirmed" : "Confirmation pending"}" disabled /></label>
          <label class="field"><span>Properties</span><input value="${store.properties.length}" disabled /></label>
        </div>
        <p class="profile-privacy-note">We collect your name and optional phone number for account support and administration. The phone number may be visible to authorized administrators; it is never shown to guests or included in the guest TV view.</p>
        <div class="profile-actions"><button class="button button-dark" type="submit">Save profile</button><span data-profile-status role="status"></span></div>
      </form>
    </section>
    <section class="form-card account-delete-card">
      <div class="form-card-heading"><div><h2>Delete your account</h2><p>Deletion removes your host profile, properties, guest details, calendar feeds and TV capabilities.</p></div></div>
      <p class="profile-privacy-note">This cannot be undone. For protection, you must have signed in within the last 15 minutes and confirm your account email. Limited security audit records may be retained temporarily.</p>
      <button class="delete-property-button" data-action="delete-cloud-account">Delete ${BRAND.productName} account</button>
    </section>
    <section class="helper-card"><span class="helper-icon">?</span><div><b>Need help?</b><p><a href="${supportPhoneHref}">${BRAND.supportPhone}</a> · <a href="mailto:${BRAND.supportEmail}">${BRAND.supportEmail}</a></p></div></section>`;
}

function formatAccountDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

async function saveCloudProfile(event) {
  event.preventDefault();
  const form = event.target;
  const fields = new FormData(form);
  const fullName = String(fields.get("fullName") || "").trim();
  const phoneInput = String(fields.get("phone") || "").trim();
  const status = form.querySelector("[data-profile-status]");
  if (!fullName || fullName.length > 160) {
    status.textContent = "Enter your name (up to 160 characters).";
    return;
  }
  let phone;
  try {
    phone = normalizeInternationalPhone(phoneInput);
  } catch (error) {
    status.textContent = error.message;
    return;
  }
  const { data: profile, error } = await supabase
    .from("host_profiles")
    .update({ full_name: fullName, phone_e164: phone })
    .eq("id", cloudUser.id)
    .select("id,full_name,phone_e164,created_at,updated_at")
    .single();
  if (error) {
    console.error("Could not save the Elora Stay host profile.", error.message);
    status.textContent = "Profile could not be saved. Check your connection and database migration.";
    return;
  }
  cloudProfile = profile;
  renderAdmin();
  showToast("Profile saved.");
}

async function deleteCloudAccount() {
  if (!window.confirm(`Permanently delete your ${BRAND.productName} account and all associated properties? This cannot be undone.`)) return;
  const confirmationEmail = window.prompt("Type your account email to confirm deletion:");
  if (confirmationEmail === null) return;
  try {
    const { data: result, error } = await supabase.functions.invoke("account-delete", {
      body: { confirmationEmail }
    });
    if (error) {
      let message = error.message || "Account deletion failed.";
      if (error.context && typeof error.context.json === "function") {
        const detail = await error.context.json();
        message = detail.error || message;
      }
      throw new Error(message);
    }
    if (!result?.deleted || !result.message) throw new Error("The account deletion response was incomplete.");
    if (result.warning) window.alert(result.warning);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem(CLOUD_ACCOUNT_KEY);
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith("stayhalo-tv-token:")) sessionStorage.removeItem(key);
    }
    sessionStorage.removeItem("stayhalo-cloud-auth");
    location.assign("/app");
  } catch (error) {
    console.error("Elora Stay account deletion failed.", error.message || error);
    showToast(error.message || "Account deletion failed. Your account was not confirmed as deleted.", true);
  }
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
    <div class="privacy-note"><span>◉</span><span>${cloudMode ? "<b>Your host workspace is protected by your account.</b> Guest screens receive only the fields intended for that property's TV link." : apiConnected ? "<b>Your host panel and TV share this private home server.</b> Settings stay on the host computer and are not sent to a cloud account." : "<b>Your information stays on this device.</b> This free demo saves in this browser. Export a backup before switching devices."}</span><button class="text-button" data-action="export">Back up settings ↗</button></div>`;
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
  const managedTvLink = cloudMode || apiConnected;
  const tvToken = managedTvLink
    ? sessionStorage.getItem(`stayhalo-tv-token:${store.activePropertyId}`)
    : "local-preview";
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
      <div class="tv-link-row"><input class="tv-link-input" type="text" readonly value="${escapeHtml(managedTvLink && !tvToken ? "Create a property TV link to display it here." : propertyGuestUrl())}" aria-label="Guest TV URL" />
        ${managedTvLink
          ? `<button class="button button-light" data-action="create-tv-link" ${isEditingLocked() ? "disabled" : ""}>${tvToken ? "Rotate TV link" : "Create TV link"}</button><button class="button button-light" data-action="copy-tv-link" ${tvToken ? "" : "disabled"}>Copy link</button>`
          : `<button class="button button-light" data-action="copy-tv-link">Copy link</button>`}</div>
      <p class="tv-link-help">${managedTvLink ? "This private capability opens only this property's guest display. Rotating it disables the old link." : `Keep your host computer running on the same trusted Wi-Fi. If this link says localhost, open ${BRAND.productName} using the computer's local IP first, then copy the link again.`}</p>
      ${store.properties.length > 1 ? `<button class="delete-property-button" data-action="delete-property" ${isEditingLocked() ? "disabled" : ""}>Delete this property</button>` : ""}
    </section>`;
}

function renderCalendars() {
  const liveFeedsDisabled = isEditingLocked() || (!cloudMode && !apiConnected);
  const feedPrivacyCopy = cloudMode
    ? `Calendar URLs are stored under your account and fetched by ${BRAND.productName}'s server. They are never returned to guest screens.`
    : "Calendar URLs are kept in the host server's private data folder and never sent to the TV screen.";
  return `
    <div class="page-heading"><div><div class="eyebrow">LESS TYPING, FEWER MISTAKES</div><h1>Bring your <em>calendar.</em></h1><p class="muted">Connect supported Airbnb, Booking.com, Agoda and Vrbo feeds, or import an .ics file.</p></div><span class="free-badge">FREE · NO CONNECTOR</span></div>
    <section class="form-card feeds-card">
      <div class="form-card-heading"><div class="form-icon mint">↻</div><div><h2>Connect booking calendars</h2><p>Keep multiple platform calendars attached to this property.</p></div></div>
      <form class="calendar-feed-form" data-feed-form>
        <label class="field"><span>Platform</span><select name="platform" ${liveFeedsDisabled ? "disabled" : ""}><option>Booking.com</option><option>Airbnb</option><option>Agoda</option><option>Vrbo</option><option>Other</option></select></label>
        <label class="field"><span>Label (optional)</span><input name="feedName" maxlength="80" placeholder="e.g. Main booking calendar" ${liveFeedsDisabled ? "disabled" : ""} /></label>
        <label class="field field-full"><span>HTTPS iCalendar export URL</span><input name="feedUrl" type="url" autocomplete="off" spellcheck="false" placeholder="Paste the platform's private .ics export link" required ${liveFeedsDisabled ? "disabled" : ""} /><small>Calendar URLs can contain private access tokens. ${feedPrivacyCopy}</small></label>
        <div class="feed-form-actions"><button class="button button-dark" type="submit" ${liveFeedsDisabled ? "disabled" : ""}>Connect calendar</button><span>Syncs this property only. Other flats have separate feeds.</span></div>
        <div class="import-feedback" data-feed-feedback aria-live="polite"></div>
      </form>
      <div class="feed-list-heading"><b>Connected feeds</b><button class="text-button" data-action="sync-calendars" ${liveFeedsDisabled ? "disabled" : ""}>Sync now ↻</button></div>
      <div class="feed-list" data-feed-list aria-live="polite"><span class="feed-empty">${cloudMode ? "Loading your private calendar feeds…" : apiConnected ? "Loading calendar feeds…" : "Start the host server and unlock editing to connect a live feed."}</span></div>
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
  if (cloudMode) {
    const token = new URLSearchParams(location.search).get("token") || "";
    try {
      const result = await loadCloudGuest(token);
      if (!result) {
        guestPropertyUnavailable = true;
        renderGuest();
        return;
      }
      const latest = mergeStore({ properties: [{ id: "cloud-guest-view", ...result }] });
      guestPropertyUnavailable = false;
      apiConnected = true;
      const status = document.querySelector("[data-guest-sync]");
      if (status) status.textContent = "LIVE · HOST";
      if (JSON.stringify(latest) !== JSON.stringify(store)) {
        store = latest;
        renderGuest();
      }
    } catch (error) {
      console.error("Could not refresh the cloud guest view.", error.message || error);
      const status = document.querySelector("[data-guest-sync]");
      if (status) status.textContent = "OFFLINE · RETRYING";
    }
    return;
  }
  const requestedPropertyId = new URLSearchParams(location.search).get("propertyId");
  if (!requestedPropertyId) return;
  if (new URLSearchParams(location.search).get("preview") === "1") return;
  const token = new URLSearchParams(location.search).get("token") || "";
  try {
    const response = await fetch(`/api/guest-state?propertyId=${encodeURIComponent(requestedPropertyId)}&token=${encodeURIComponent(token)}`, { cache: "no-store" });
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
    console.error("Could not refresh the shared Elora Stay guest guide.", error);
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
  const tvToken = sessionStorage.getItem(`stayhalo-tv-token:${store.activePropertyId}`);
  if (cloudMode && !tvToken) {
    showToast("Create a TV link for this property before opening its cloud guest view.", true);
    return;
  }
  screen = "guest";
  guestSlide = 0;
  const url = new URL(location.href);
  url.searchParams.set("view", "guest");
  url.searchParams.delete("preview");
  if (cloudMode) {
    url.searchParams.delete("propertyId");
    url.searchParams.set("token", tvToken);
  } else {
    url.searchParams.set("propertyId", store.activePropertyId);
    if (apiConnected && tvToken) url.searchParams.set("token", tvToken);
    else if (apiConnected) url.searchParams.set("preview", "1");
  }
  history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
  renderGuest();
  startGuestBackgroundRotation();
}

function fromGuestView() {
  if (cloudMode) {
    location.assign(`${location.origin}${location.pathname}`);
    return;
  }
  screen = "admin";
  guestPropertyUnavailable = false;
  const url = new URL(location.href);
  url.searchParams.delete("view");
  url.searchParams.delete("propertyId");
  url.searchParams.delete("token");
  url.searchParams.delete("preview");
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
  if (cloudMode) {
    if (!cloudUser) {
      list.innerHTML = '<span class="feed-empty">Sign in to manage this property’s calendar feeds.</span>';
      return;
    }
    try {
      const result = await invokeCloudCalendar({ action: "list", propertyId: store.activePropertyId });
      calendarFeeds = result.feeds;
      renderCalendarFeedList();
    } catch (error) {
      console.error("Could not load cloud calendar feeds.", error.message || error);
      list.innerHTML = `<span class="feed-empty feed-error">${escapeHtml(error.message || "Calendar feeds could not be loaded.")}</span>`;
    }
    return;
  }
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
    console.error("Could not load Elora Stay calendar feeds.", error);
    list.innerHTML = `<span class="feed-empty feed-error">${escapeHtml(error.message || "Calendar feeds could not be loaded.")}</span>`;
  }
}

async function invokeCloudCalendar(body) {
  const { data: result, error } = await supabase.functions.invoke("calendar-sync", { body });
  if (error) {
    let message = error.message || "Calendar service request failed.";
    if (error.context && typeof error.context.json === "function") {
      try {
        const detail = await error.context.json();
        if (typeof detail?.error === "string") message = detail.error;
      } catch {
        // The function may return a non-JSON network error.
      }
    }
    throw new Error(message);
  }
  if (!result || typeof result.error === "string") {
    throw new Error(result?.error || "Calendar service returned an invalid response.");
  }
  return result;
}

async function refreshCloudStore() {
  const records = await loadCloudRecords();
  const updatedStore = cloudRowsToStore(records, store);
  if (!updatedStore) throw new Error("The cloud workspace has no properties.");
  store = mergeStore(updatedStore);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (error) {
    console.error("Could not cache the refreshed Elora Stay cloud workspace.", error);
    showToast("Cloud data is current, but this browser could not update its local cache.", true);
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
  if (isEditingLocked() || (!cloudMode && !apiConnected)) return;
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
    if (cloudMode) {
      const result = await invokeCloudCalendar({
        action: "add",
        propertyId: store.activePropertyId,
        platform,
        name: fields.get("feedName")?.trim() || platform,
        url
      });
      form.reset();
      feedback.className = "import-feedback import-success";
      feedback.textContent = result.message;
      await refreshCloudStore();
      calendarFeeds = result.feeds;
      renderAdmin();
      showToast(result.updated ? "Calendar connected and next stay imported." : "Calendar saved. Check its status below.");
      return;
    }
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
  if (isEditingLocked() || (!cloudMode && !apiConnected)) return;
  const button = document.querySelector('[data-action="sync-calendars"]');
  if (button) {
    button.disabled = true;
    button.textContent = "Syncing…";
  }
  try {
    if (cloudMode) {
      const result = await invokeCloudCalendar({ action: "sync", propertyId: store.activePropertyId });
      await refreshCloudStore();
      calendarFeeds = result.feeds;
      renderAdmin();
      showToast(result.updated
        ? "The next stay is up to date."
        : result.successfulFeeds
          ? "Feeds checked; no upcoming reservation was found."
          : "Calendar feeds checked. Review the connection status below.");
      return;
    }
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
    console.error("Could not sync Elora Stay calendar feeds.", error);
    showToast(error.message || "Calendar sync failed.", true);
    if (button) {
      button.disabled = false;
      button.textContent = "Sync now ↻";
    }
  }
}

async function deleteCalendarFeed(feedId) {
  if (isEditingLocked() || (!cloudMode && !apiConnected)) return;
  if (!window.confirm("Remove this calendar feed from the selected property?")) return;
  try {
    if (cloudMode) {
      const result = await invokeCloudCalendar({
        action: "delete",
        propertyId: store.activePropertyId,
        feedId
      });
      calendarFeeds = result.feeds;
      renderCalendarFeedList();
      showToast("Calendar feed removed.");
      return;
    }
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
    console.error("Could not remove the Elora Stay calendar feed.", error);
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
  link.download = `elora-stay-${(data.property.name || "settings").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast("Backup downloaded.");
}

function showUnlockForm() {
  if (document.querySelector(".modal-backdrop")) return;
  app.insertAdjacentHTML("beforeend", `<div class="modal-backdrop"><form class="unlock-modal" data-login-form>
    <button class="modal-close" type="button" data-action="close-modal" aria-label="Close">×</button>
    <span class="form-icon mint">⌁</span><h2>Host access</h2>
    <p>Enter the host PIN shown in the ${BRAND.productName} server terminal.</p>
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

async function addProperty(event) {
  event.preventDefault();
  if (isEditingLocked()) return;
  const form = event.target;
  const name = new FormData(form).get("propertyName")?.trim();
  const errorLabel = form.querySelector("[data-form-error]");
  if (!name) {
    errorLabel.textContent = "Enter a name for this property.";
    return;
  }
  const record = createProperty(name);
  if (cloudMode) {
    try {
      await saveCloudRecord(record);
    } catch (error) {
      console.error("Could not create a cloud property.", error.message || error);
      errorLabel.textContent = "The property was not created in the cloud. Check your connection and try again.";
      return;
    }
  }
  store.properties.push(record);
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

async function deleteProperty(event) {
  event.preventDefault();
  if (isEditingLocked() || store.properties.length < 2) return;
  const deletedId = store.activePropertyId;
  if (cloudMode) {
    try {
      await deleteCloudRecord(deletedId);
    } catch (error) {
      console.error("Could not delete the cloud property.", error.message || error);
      event.target.querySelector("[data-form-error]").textContent = "The property was not deleted from the cloud. Check your connection and try again.";
      return;
    }
  }
  const deletedName = data.property.name;
  store.properties = store.properties.filter((record) => record.id !== deletedId);
  store.activePropertyId = store.properties[0].id;
  route = "overview";
  document.querySelector(".modal-backdrop")?.remove();
  saveData();
  renderAdmin();
  showToast(`${deletedName} deleted.`);
}

async function copyPropertyTvLink() {
  if ((cloudMode || apiConnected) && !sessionStorage.getItem(`stayhalo-tv-token:${store.activePropertyId}`)) {
    showToast("Create this property's TV link before copying it.", true);
    return;
  }
  try {
    await navigator.clipboard.writeText(propertyGuestUrl());
    showToast("TV link copied.");
  } catch (error) {
    console.error("Could not copy the TV link.", error);
    showToast("Copy is unavailable here. Select and copy the TV link instead.", true);
  }
}

async function rotateCloudTvLink() {
  if (!cloudMode || !cloudUser || isEditingLocked()) return;
  try {
    await createCloudTvToken(store.activePropertyId);
    renderAdmin();
    showToast("TV link created. Any previous link for this property has been revoked.");
  } catch (error) {
    console.error("Could not create a cloud TV link.", error.message || error);
    showToast("Could not create the TV link. Confirm the Supabase migration was applied.", true);
  }
}

async function createLocalTvLink() {
  if (!apiConnected || isEditingLocked()) return;
  try {
    const response = await fetch("/api/tv-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ propertyId: store.activePropertyId })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not create the TV link.");
    if (typeof result.token !== "string" || !/^[0-9a-f]{64}$/.test(result.token)) {
      throw new Error("The host server did not return a valid TV link.");
    }
    sessionStorage.setItem(`stayhalo-tv-token:${store.activePropertyId}`, result.token);
    renderAdmin();
    showToast("TV link created. Any previous link for this property has been revoked.");
  } catch (error) {
    console.error("Could not create a local TV link.", error.message || error);
    showToast(error.message || "Could not create the TV link.", true);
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
  if (cloudMode) {
    try {
      if (document.querySelector(".admin-shell")) {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        if (!(await saveToHost())) return;
      }
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      const keepLocalWorkspace = pendingLocalImport.length > 0;
      for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
        const key = sessionStorage.key(index);
        if (key?.startsWith("stayhalo-tv-token:")) sessionStorage.removeItem(key);
      }
      if (!keepLocalWorkspace) {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      }
      localStorage.removeItem(CLOUD_ACCOUNT_KEY);
      store = createDefaultStore();
      pendingLocalImport = [];
      cloudUser = null;
      cloudProfile = null;
      adminToken = "";
      cloudAuthMode = "signin";
      renderCloudAuth("Signed out.");
    } catch (error) {
      console.error("Could not securely sign out of Elora Stay cloud.", error.message || error);
      showToast("Sign-out failed. Check your connection and try again.", true);
    }
    return;
  }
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
    console.error("Could not lock the Elora Stay host session.", error);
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
    case "cloud-signout": lockHost(); break;
    case "cloud-google": signInWithGoogle(); break;
    case "cloud-auth-mode":
      cloudAuthMode = actionTarget.dataset.mode;
      renderCloudAuth();
      break;
    case "cloud-import-local": importBrowserProperties(); break;
    case "cloud-keep-cloud": continueWithCloudWorkspace(); break;
    case "delete-cloud-account": deleteCloudAccount(); break;
    case "create-tv-link":
      if (cloudMode) rotateCloudTvLink();
      else createLocalTvLink();
      break;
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
  if (event.target.matches("[data-cloud-auth-form]")) submitCloudAuth(event);
  else if (event.target.matches("[data-cloud-profile-form]")) saveCloudProfile(event);
  else if (event.target.matches("[data-login-form]")) unlockHost(event);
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
  const cloudRequired = import.meta.env.VITE_STAYHALO_CLOUD_REQUIRED?.trim() === "true"
    || (import.meta.env.PROD && import.meta.env.VITE_STAYHALO_CLOUD_REQUIRED?.trim() !== "false");
  if (cloudRequired && cloudConfigurationState !== "configured") {
    renderCloudSetupError("This deployment requires Supabase cloud mode. Configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before building.");
    return;
  }
  if (cloudConfigurationState === "incomplete") {
    renderCloudSetupError("Set both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, or leave both blank to run the local app.");
    return;
  }
  if (isGuestView) {
    screen = "guest";
    if (cloudMode) {
      try {
        const result = await loadCloudGuest(parameters.get("token") || "");
        apiConnected = true;
        if (!result) {
          guestPropertyUnavailable = true;
        } else {
          store = mergeStore({ properties: [{ id: "cloud-guest-view", ...result }] });
          guestPropertyUnavailable = false;
        }
      } catch (error) {
        apiConnected = false;
        guestPropertyUnavailable = true;
        console.error("Could not load the cloud guest view.", error.message || error);
      }
    } else {
      if (parameters.get("preview") === "1") {
        const localRecord = store.properties.find((record) => record.id === requestedPropertyId);
        guestPropertyUnavailable = Boolean(requestedPropertyId && !localRecord);
        if (localRecord) store = { properties: [localRecord], activePropertyId: requestedPropertyId };
      } else {
        try {
          const token = parameters.get("token") || "";
          const response = await fetch(`/api/guest-state?propertyId=${encodeURIComponent(requestedPropertyId || "")}&token=${encodeURIComponent(token)}`, { cache: "no-store" });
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
          console.info("Elora Stay is using this device's saved guest view.", error);
          const localRecord = store.properties.find((record) => record.id === requestedPropertyId);
          guestPropertyUnavailable = Boolean(requestedPropertyId && !localRecord);
          if (localRecord) store = { properties: [localRecord], activePropertyId: requestedPropertyId };
        }
      }
    }
  } else if (cloudMode) {
    const requestedAuthMode = parameters.get("mode");
    if (requestedAuthMode === "signup" || requestedAuthMode === "signin") {
      cloudAuthMode = requestedAuthMode;
    }
    try {
      const { data: sessionResult, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (!sessionResult.session) {
        renderCloudAuth();
        return;
      }
      const resetRequested = parameters.get("type") === "recovery" || location.hash.includes("type=recovery");
      if (resetRequested) {
        cloudAuthMode = "password-update";
        cloudResetPassword = true;
      }
      if (cloudResetPassword) {
        renderCloudAuth();
        return;
      }
      await startCloudWorkspace(sessionResult.session);
    } catch (error) {
      console.error("Could not initialize the cloud workspace.", error.message || error);
      renderCloudSetupError("Cloud sign-in succeeded, but the workspace could not be loaded. Confirm the Supabase migration and RLS setup.");
    }
    return;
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
      console.info("Elora Stay is running locally without its shared host server.", error);
    }
  }
  if (!(cloudMode && isGuestView)) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (error) {
      console.error("Could not cache Elora Stay settings on this device.", error);
    }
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
    console.error("Elora Stay offline support could not be enabled.", error);
  });
}
