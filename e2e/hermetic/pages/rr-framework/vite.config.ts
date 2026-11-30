import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// Not minified: frames keep their function names, as on the other pages.
// Source maps: the e2e build reads them to check where the SDK came from
// (React Router warns about them in production: errors only, then).
export default defineConfig({
  base: "/rr-framework/",
  plugins: [reactRouter()],
  build: { minify: false, sourcemap: true },
  logLevel: "error",
});
