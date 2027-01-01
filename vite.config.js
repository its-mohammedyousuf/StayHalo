import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDirectory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        app: `${rootDirectory}index.html`,
        admin: `${rootDirectory}admin.html`
      }
    }
  }
});
