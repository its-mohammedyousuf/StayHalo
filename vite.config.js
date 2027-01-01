import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { BRAND } from "./supabase/functions/_shared/branding.js";

const rootDirectory = fileURLToPath(new URL(".", import.meta.url));
const outputDirectory = resolve(rootDirectory, "dist");
const iconTypeByExtension = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
};

const brandingManifestPlugin = {
  name: "stayhalo-branding-manifest",
  async writeBundle() {
    const manifestPath = resolve(outputDirectory, "manifest.webmanifest");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.name = `${BRAND.productName} Guest Welcome`;
    manifest.short_name = BRAND.shortName;
    manifest.description = `${BRAND.productName} guest welcome app.`;
    manifest.theme_color = BRAND.colors.background;
    manifest.background_color = BRAND.colors.background;
    const iconExtension = BRAND.appIconPath.match(/\.[a-z0-9]+(?:\?.*)?$/i)?.[0].split("?")[0].toLowerCase();
    const iconType = iconTypeByExtension[iconExtension];
    if (!iconType) throw new Error("The configured app icon must use SVG, PNG, JPEG, or WebP.");
    manifest.icons = manifest.icons.map((icon) => ({
      ...icon,
      src: BRAND.appIconPath,
      type: iconType,
      sizes: iconType === "image/svg+xml" ? "any" : "512x512"
    }));
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
};

export default defineConfig({
  plugins: [brandingManifestPlugin],
  build: {
    rollupOptions: {
      input: {
        app: `${rootDirectory}index.html`,
        admin: `${rootDirectory}admin.html`,
        marketing: `${rootDirectory}marketing.html`,
        privacy: `${rootDirectory}privacy.html`,
        terms: `${rootDirectory}terms.html`
      }
    }
  }
});
