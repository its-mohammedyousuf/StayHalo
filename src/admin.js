import { cloudConfigurationState, supabase } from "./cloud-client.js";
import { BRAND } from "./branding.js";
import "./styles.css";

const app = document.querySelector("#admin-app");
const brandMark = `<span class="brand-mark" aria-hidden="true">${BRAND.logoPath
  ? `<img src="${BRAND.logoPath}" alt="" />`
  : "⌂"}</span>`;
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);

function renderMessage(title, message, action = "") {
  app.innerHTML = `<main class="cloud-auth-shell"><section class="cloud-auth-card">
    <a class="brand cloud-auth-brand" href="${BRAND.websiteUrl}">${brandMark}<span>${BRAND.productName}</span></a>
    <div class="eyebrow">ADMINISTRATOR ACCESS</div><h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>${action}
  </section></main>`;
}

function renderDashboard(totals, hosts) {
  const rows = hosts.map((host) => `<tr>
    <td>${escapeHtml(host.host_name || "—")}</td>
    <td>${escapeHtml(host.email || "—")}</td>
    <td>${escapeHtml(host.phone_e164 || "Not provided")}</td>
    <td>${escapeHtml(formatDate(host.registration_date))}</td>
    <td><span class="admin-status">${escapeHtml(host.account_status || "unknown")}</span></td>
    <td>${Math.max(0, Number(host.property_count) || 0)}</td>
    <td>${escapeHtml(formatDate(host.last_login))}</td>
  </tr>`).join("");
  app.innerHTML = `<main class="secure-admin-page">
    <header class="secure-admin-header">
      <a class="brand" href="${BRAND.websiteUrl}">${brandMark}<span>${BRAND.productName}</span></a>
      <nav><a href="/app">Host dashboard</a><button class="button button-light" data-admin-action="signout">Sign out</button></nav>
    </header>
    <section class="secure-admin-content">
      <div class="page-heading"><div><div class="eyebrow">PRIVATE OPERATIONS</div><h1>Administrator <em>overview.</em></h1>
        <p class="muted">Account-level information only. Guest details, Wi-Fi secrets, booking records and calendar URLs are not shown.</p>
      </div><button class="button button-light" data-admin-action="refresh">Refresh data</button></div>
      <div class="admin-metric-grid">
        <article class="admin-metric"><span>REGISTERED HOSTS</span><b>${Number(totals.hostCount) || 0}</b></article>
        <article class="admin-metric"><span>PROPERTIES</span><b>${Number(totals.propertyCount) || 0}</b></article>
        <article class="admin-metric"><span>NEW HOSTS · 30 DAYS</span><b>${Number(totals.newRegistrations) || 0}</b></article>
      </div>
      <section class="form-card admin-hosts-card">
        <div class="form-card-heading"><div><h2>Host accounts</h2><p>Registration date, status, contact and property count.</p></div></div>
        <div class="admin-export-actions">
          <button class="button button-dark" data-admin-action="download">Download XLSX</button>
          <button class="button button-light" data-admin-action="email">Email secure link to ${BRAND.supportEmail}</button>
        </div>
        <p class="admin-export-note" data-admin-status role="status">Email delivery requires the configured provider and sends only after you confirm.</p>
        <div class="admin-table-scroll"><table class="admin-host-table">
          <thead><tr><th>Host</th><th>Email</th><th>Phone</th><th>Registered</th><th>Status</th><th>Properties</th><th>Last sign-in</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="7">No registered hosts.</td></tr>`}</tbody>
        </table></div>
      </section>
      <p class="admin-privacy-note">Exports are audited. Email uses a single-use download link that expires after 10 minutes; the XLSX is not sent as an attachment.</p>
    </section>
  </main>`;
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

async function authorizedFetch(path, options = {}) {
  const { data: sessionResult, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  const token = sessionResult.session?.access_token;
  if (!token) throw new Error("Your session expired. Sign in again.");
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL.replace(/\/+$/, "")}/functions/v1/${path}`, {
    ...options,
    headers: {
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    },
    cache: "no-store"
  });
  return response;
}

async function loadOverview() {
  const response = await authorizedFetch("admin-overview", {
    method: "POST",
    body: "{}"
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Administrator data could not be loaded.");
  if (!result.totals || !Array.isArray(result.hosts)) throw new Error("Administrator response was incomplete.");
  renderDashboard(result.totals, result.hosts);
}

async function handleDashboardAction(event) {
  const button = event.target.closest("[data-admin-action]");
  if (!button) return;
  const action = button.dataset.adminAction;
  if (action === "signout") {
    const { error } = await supabase.auth.signOut();
    if (error) {
      setAdminStatus(error.message || "Sign out failed.", true);
      return;
    }
    location.assign("/app");
    return;
  }
  if (action === "refresh") {
    button.disabled = true;
    try {
      await loadOverview();
    } catch (error) {
      setAdminStatus(error.message || "Could not refresh administrator data.", true);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
    return;
  }
  if (action === "email" && !window.confirm(`Send a one-use, 10-minute XLSX download link to ${BRAND.supportEmail}?`)) {
    return;
  }
  button.disabled = true;
  try {
    const response = await authorizedFetch("admin-export", {
      method: "POST",
      body: JSON.stringify({ action })
    });
    if (action === "download") {
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || "XLSX download failed.");
      }
      const file = await response.blob();
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${BRAND.shortName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-hosts-${new Date().toISOString().slice(0, 10)}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
      setAdminStatus("XLSX downloaded. The export event was recorded.");
    } else {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Email delivery failed.");
      setAdminStatus(result.message || "Secure export email was sent.");
    }
  } catch (error) {
    setAdminStatus(error.message || "Export request failed.", true);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

function setAdminStatus(message, isError = false) {
  const status = document.querySelector("[data-admin-status]");
  if (status) {
    status.textContent = message;
    status.classList.toggle("admin-status-error", isError);
  }
}

async function initialize() {
  if (cloudConfigurationState !== "configured") {
    renderMessage("Cloud setup required", "Configure the public Supabase URL and anon key before using the administrator console.");
    return;
  }
  try {
    const { data: sessionResult, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionResult.session) {
      renderMessage("Sign in required", `Sign in with an authorized ${BRAND.productName} administrator account.`, '<a class="button button-dark cloud-auth-submit" href="/app?mode=signin">Sign in</a>');
      return;
    }
    const { data: isAdmin, error: roleError } = await supabase.rpc("is_current_user_admin");
    if (roleError) throw roleError;
    if (isAdmin !== true) {
      renderMessage("Access denied", "This account is not authorized to view administrator information.", '<button class="button button-light" data-admin-action="signout">Sign out</button>');
      return;
    }
    renderMessage("Loading", "Loading authorized account summary.");
    await loadOverview();
  } catch (error) {
    console.error("Could not initialize the Elora Stay administrator console.", error);
    renderMessage("Administrator console unavailable", error.message || "Check your session and cloud configuration.");
  }
}

initialize();
app.addEventListener("click", handleDashboardAction);
