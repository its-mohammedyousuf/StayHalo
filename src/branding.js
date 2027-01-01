import { BRAND } from "../supabase/functions/_shared/branding.js";

export { BRAND };

function setMetaContent(selector, value) {
  const element = document.querySelector(selector);
  if (element) element.content = value;
}

function applyBranding() {
  const root = document.documentElement;
  root.style.setProperty("--brand-primary", BRAND.colors.primary);
  root.style.setProperty("--brand-primary-dark", BRAND.colors.primaryDark);
  root.style.setProperty("--brand-secondary", BRAND.colors.secondary);
  root.style.setProperty("--brand-accent", BRAND.colors.accent);
  root.style.setProperty("--brand-background", BRAND.colors.background);
  root.style.setProperty("--brand-font-body", BRAND.fonts.body);
  root.style.setProperty("--brand-font-display", BRAND.fonts.display);

  const title = document.querySelector("title");
  if (title?.dataset.brandTitle) {
    title.textContent = `${BRAND.productName} — ${title.dataset.brandTitle}`;
  }
  setMetaContent('meta[name="application-name"]', BRAND.productName);
  setMetaContent('meta[name="theme-color"]', BRAND.colors.background);
  const description = document.querySelector("[data-brand-description]");
  if (description) description.content = description.content.replaceAll("[brand]", BRAND.productName);

  for (const icon of document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')) {
    icon.href = icon.rel === "apple-touch-icon" ? BRAND.appIconPath : BRAND.faviconPath;
  }

  for (const element of document.querySelectorAll("[data-brand-name]")) {
    element.textContent = BRAND.productName;
  }
  for (const element of document.querySelectorAll("[data-brand-aria-label]")) {
    element.setAttribute("aria-label", `${BRAND.productName} ${element.dataset.brandAriaLabel}`);
  }
  for (const element of document.querySelectorAll("[data-brand-tagline]")) {
    element.textContent = BRAND.tagline;
  }
  for (const element of document.querySelectorAll("[data-brand-phone]")) {
    element.href = `tel:${BRAND.supportPhone.replace(/[^\d+]/g, "")}`;
    element.textContent = BRAND.supportPhone;
  }
  for (const element of document.querySelectorAll("[data-brand-email]")) {
    element.href = `mailto:${BRAND.supportEmail}`;
    element.textContent = BRAND.supportEmail;
  }
  for (const element of document.querySelectorAll("[data-brand-link]")) {
    const destinations = {
      website: BRAND.websiteUrl,
      privacy: BRAND.privacyPolicyUrl,
      terms: BRAND.termsUrl
    };
    const destination = destinations[element.dataset.brandLink];
    if (destination) element.href = destination;
  }
  for (const element of document.querySelectorAll("[data-brand-logo]")) {
    if (!BRAND.logoPath) continue;
    const image = document.createElement("img");
    image.src = BRAND.logoPath;
    image.alt = "";
    element.replaceChildren(image);
  }
}

applyBranding();
