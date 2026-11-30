import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync("./package.json", "utf8")) as {
  version: string;
};

const define = { __SDK_VERSION__: JSON.stringify(version) };

// The adapters import the core through the package's own name and keep that
// import external, so `.` and every adapter entry share one instance of the
// core in both the ESM and the CJS build. A bundled copy per
// adapter would give each its own `observe`: init() in one, setRoute() in
// another that was never started.
const external = [
  "@nestjs/observe-browser",
  "web-vitals",
  "@angular/core",
  "@angular/router",
  "react",
  "react-router",
  "@tanstack/react-router",
  "next",
  /^next\//,
];

export default defineConfig([
  {
    // The add-ons hold no core: they reach it through init's hub.
    entry: { index: "src/index.ts", angular: "src/angular/index.ts", addons: "src/addons/index.ts", vue: "src/vue/index.ts" },
    format: ["esm", "cjs"],
    target: "es2020",
    platform: "browser",
    dts: true,
    sourcemap: true,
    treeshake: true,
    splitting: false,
    external,
    define,
  },
  {
    // Client components: each carries the directive React Server Components
    // read, so a Next or React Router app can import them from a layout.
    // React Router's and TanStack Router's adapters are entries of their own:
    // an app on one router bundles nothing of the other, and `./react` stays
    // free of any router import.
    entry: {
      react: "src/react/index.ts",
      next: "src/next/index.ts",
      "react-router": "src/react-router/index.ts",
      "tanstack-router": "src/tanstack-router/index.ts",
    },
    format: ["esm", "cjs"],
    target: "es2020",
    platform: "browser",
    dts: true,
    sourcemap: true,
    splitting: false,
    external,
    define,
    banner: { js: '"use client";' },
  },
  {
    // Bundler plugins: node-side, loaded from vite.config / webpack.config
    // in either module system.
    entry: { vite: "src/vite/index.ts", webpack: "src/webpack/index.ts" },
    format: ["esm", "cjs"],
    target: "node20",
    platform: "node",
    dts: true,
    sourcemap: false,
    splitting: false,
    define,
  },
  {
    entry: { cli: "src/cli/index.ts" },
    format: ["cjs"],
    target: "node20",
    platform: "node",
    sourcemap: false,
    splitting: false,
    define,
    banner: { js: "#!/usr/bin/env node" },
  },
]);
