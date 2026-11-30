// Size budget: what the core costs an app that bundles it - the published
// `.` entry (dist/index.js) with its one dependency, web-vitals' attribution
// build, minified and gzipped. Fails over the budget.
//
// The attribution build is counted because the core imports it whatever the
// options say, and an app that already uses plain `web-vitals` gets no
// discount: the two builds are separate modules. The core alone is printed
// beside it, for telling the SDK's own growth from the dependency's.
//
// The budget is raised on purpose, when a feature is worth its bytes, never
// by drift: run `npm run build` first, since this measures what would ship.
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const BUDGET = 17.5 * 1024;
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const DIST = "dist/index.js";
if (!existsSync(DIST)) {
  console.error(`${DIST} is missing: run \`npm run build\` first. The budget is on what is published.`);
  process.exit(1);
}

async function measure(entry, external, platform = "browser") {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: "esm",
    target: platform == "node" ? "node20" : "es2020",
    platform,
    write: false,
    external,
    define: { __SDK_VERSION__: JSON.stringify(version) },
    logLevel: "silent",
  });
  const code = result.outputFiles[0].contents;
  return { min: code.length, gzip: gzipSync(code, { level: 9 }).length };
}

const peers = ["web-vitals", "@nestjs/observe-browser", "@angular/*", "react", "react/*", "react-router", "@tanstack/*", "next", "next/*", "rxjs"];
const shipped = await measure(DIST, []);
const rows = [
  ["core, as an app bundles it", shipped],
  ["  of which the core alone", await measure(DIST, ["web-vitals", "web-vitals/*"])],
  // Each adapter's own code, on top of the core.
  ["angular adapter", await measure("src/angular/index.ts", peers)],
  ["react adapter", await measure("src/react/index.ts", peers)],
  ["react-router adapter", await measure("src/react-router/index.ts", peers)],
  ["tanstack-router adapter", await measure("src/tanstack-router/index.ts", peers)],
  ["next adapter", await measure("src/next/index.ts", peers)],
  ["vue adapter", await measure("src/vue/index.ts", peers)],
  // Outside the budget: opt-in, each tree-shaken to what an app imports.
  ["add-ons (all four)", await measure("src/addons/index.ts", peers)],
  // Node-side, never in a page: build tooling.
  ["vite plugin (node)", await measure("src/vite/index.ts", [], "node")],
  ["webpack plugin (node)", await measure("src/webpack/index.ts", [], "node")],
  ["cli (node)", await measure("src/cli/index.ts", [], "node")],
];
for (const [name, { min, gzip }] of rows) {
  console.log(`${name.padEnd(27)} ${String(min).padStart(6)} B min  ${String(gzip).padStart(6)} B min+gzip`);
}
const ok = shipped.gzip <= BUDGET;
console.log(`\nbudget (core as an app bundles it): ${shipped.gzip} / ${BUDGET} B min+gzip - ${ok ? "OK" : "OVER"}`);
process.exit(ok ? 0 : 1);
