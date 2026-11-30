// Builds what the perf harness serves into .tmp/perf/site:
//
// - sdk.js: the core with web-vitals, bundled and minified the way an app's
//   production build ships it (esbuild, es2020, as scripts/size.mjs measures
//   it), in a script of its own so a CPU profile can tell its frames from
//   the page's. It sets window.observe and calls init() with
//   window.__PERF__.options, timing that call in window.__initMs.
// - sdk.dev.js: the same, unminified with names kept, for profiles whose
//   function names have to be read.
// - app.js: the page script, as it is.
// - adapters/<name>.js: a framework's page (site/adapters/), bundled with its
//   framework and the SDK from this repo's sources - one core, reached by
//   the package's name from the adapter and the page alike.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
export const SITE = join(repo, ".tmp/perf/site");

const entry = `
import { observe } from ${JSON.stringify(join(repo, "src/index.ts"))};
const cfg = window.__PERF__ || {};
window.observe = observe;
if (cfg.options) {
  const t0 = performance.now();
  observe.init(cfg.options);
  window.__initMs = performance.now() - t0;
}
`;

export async function buildSite() {
  mkdirSync(SITE, { recursive: true });
  const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  const common = {
    stdin: { contents: entry, resolveDir: repo, loader: "js", sourcefile: "sdk-entry.js" },
    bundle: true,
    format: "iife",
    target: "es2020",
    platform: "browser",
    define: { __SDK_VERSION__: JSON.stringify(version) },
    logLevel: "silent",
  };
  await build({ ...common, minify: true, outfile: join(SITE, "sdk.js") });
  await build({ ...common, minify: false, keepNames: true, outfile: join(SITE, "sdk.dev.js") });
  copyFileSync(join(here, "site/app.js"), join(SITE, "app.js"));
  // The package's name and its entries, from the sources.
  const fromSource = {
    name: "sdk-from-source",
    setup(b) {
      b.onResolve({ filter: /^@nestjs\/observe-browser(\/[a-z-]+)?$/ }, (args) => ({
        path: join(repo, "src", args.path === "@nestjs/observe-browser" ? "index.ts" : `${args.path.split("/")[2]}/index.ts`),
      }));
    },
  };
  for (const [name, file] of [
    ["react", "react.tsx"],
    ["vue", "vue.ts"],
    ["angular", "angular.ts"],
  ]) {
    await build({
      entryPoints: [join(here, "site/adapters", file)],
      bundle: true,
      minify: false,
      format: "iife",
      target: "es2020",
      platform: "browser",
      jsx: "automatic",
      // Not the repo's tsconfig: these pages are no part of its type check.
      tsconfigRaw: { compilerOptions: {} },
      define: {
        __SDK_VERSION__: JSON.stringify(version),
        "process.env.NODE_ENV": '"production"',
        __VUE_OPTIONS_API__: "true",
        __VUE_PROD_DEVTOOLS__: "false",
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
        ngDevMode: "false",
        ngJitMode: "true",
      },
      plugins: [fromSource],
      outfile: join(SITE, "adapters", `${name}.js`),
      logLevel: "silent",
    });
  }
  const sdk = readFileSync(join(SITE, "sdk.js"));
  return { version, sdkBytes: sdk.length, sdkGzip: gzipSync(sdk, { level: 9 }).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await buildSite());
}
