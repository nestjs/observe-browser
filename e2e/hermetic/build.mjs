// Builds what the hermetic e2e serves, the way an app gets it:
//
// 1. The SDK package, built by the repo's own tsup config into a private
//    install, `.tmp/e2e-hermetic/app/node_modules/@nestjs/observe-browser`
//    (package.json, LICENSE, dist/). The repo's `dist/` is left alone:
//    `npm run check` deletes it, and others build in this repo.
// 2. Each fixture page under `pages/`, bundled by esbuild as an app's
//    bundler would: `@nestjs/observe-browser` and its subpaths resolve by
//    package name, through that install's `exports` map, so `./react`
//    imports the core by name and the page holds one copy of it. Not
//    minified: frames keep their function names, and lines and columns can
//    be checked against the bundle's own text. React builds for production.
// 3. Debug ids, as an app's build adds them: the installed package's own
//    bin, `observe-browser sourcemaps inject`, over each page's output. The
//    manifest keeps each bundle's id, for the frames' `di`.
// 4. Each React Router framework-mode app under `pages/` (a
//    `react-router.config.ts`, no `main.tsx`), built by React Router's own
//    CLI as the app would be, from a copy next to the install: the SDK
//    resolves to the install, the rest to the repo's node_modules. SPA mode:
//    `build/client` is files, its index.html served for each of its routes.
// 5. Each Next.js app under `pages/` (a `next.config.mjs`), built by
//    `next build` from a copy next to the install, then given debug ids by
//    the installed bin, as the docs say to after a Turbopack build. It is
//    not served from files: the e2e's global setup runs `next start` over
//    the build, and the manifest keeps what that takes.
//
//   node e2e/hermetic/build.mjs        (the e2e's global setup runs it)
//
// Writes `.tmp/e2e-hermetic/pages/<name>/{index.html,assets/…}` and
// `.tmp/e2e-hermetic/manifest.json`: per page, its HTML and script path, or
// for a Next.js app how to start it.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import { build as tsup } from "tsup";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
const out = join(repo, ".tmp/e2e-hermetic");
const app = join(out, "app");
const pkg = join(app, "node_modules/@nestjs/observe-browser");
const NAME = "@nestjs/observe-browser";

if (process.cwd() !== repo) process.chdir(repo); // tsup reads tsup.config.ts from cwd
rmSync(out, { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });

// The app the pages belong to: without a package.json of its own here, the
// repo's (named @nestjs/observe-browser) would be the enclosing package, and
// a self-reference could resolve to the repo's dist instead of the install.
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "observe-e2e-app", private: true, type: "module" }, null, 2));

// 1. The package, as `npm pack` would ship it: package.json, LICENSE, dist.
await tsup({ outDir: join(pkg, "dist"), dts: false, silent: true });
const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
for (const file of manifest.files) {
  if (file !== "dist") cpSync(join(repo, file), join(pkg, file));
}
writeFileSync(join(pkg, "package.json"), JSON.stringify(manifest, null, 2));

/** Resolves the SDK by name from the app's install, never from the repo. */
const installed = {
  name: "installed-sdk",
  setup(build) {
    build.onResolve({ filter: /^@nestjs\/observe-browser(\/.*)?$/ }, (args) =>
      args.pluginData === "installed"
        ? undefined
        : build.resolve(args.path, { kind: args.kind, resolveDir: app, pluginData: "installed" }),
    );
  },
};

const pagesDir = join(here, "pages");
const pages = {};
// A page built from another page's entry, its own directory holding only
// its index.html: on another major of its router, from an aliased dev
// dependency, or the same app under a path of its own that it reads its
// setup from.
const variants = {
  "vue-router-5": { of: "vue", alias: { "vue-router": "vue-router-v5" } },
  "angular-early": { of: "angular" },
  "angular-zone": { of: "angular" },
};
// One core per page: the adapters must reach it by name, not carry a copy.
const marker = (text) => text.split('"observe=b1"').length - 1;
const coreMarkers = marker(readFileSync(join(pkg, "dist/index.js"), "utf8"));
for (const name of readdirSync(pagesDir)) {
  const src = join(pagesDir, name);
  const entry = ["main.tsx", "main.ts"].map((f) => join(pagesDir, variants[name]?.of ?? name, f)).find(existsSync);
  if (!entry) continue;
  const dest = join(out, "pages", name);
  const result = await bundle({
    entryPoints: { app: entry },
    bundle: true,
    minify: false,
    sourcemap: true,
    format: "esm",
    target: "es2020",
    platform: "browser",
    jsx: "automatic",
    // Not the repo's tsconfig: its `paths` map the package name to src/.
    tsconfigRaw: { compilerOptions: {} },
    outdir: dest,
    entryNames: "assets/[name]-[hash]",
    metafile: true,
    define: { "process.env.NODE_ENV": '"production"' },
    alias: variants[name]?.alias,
    plugins: [installed],
    logLevel: "warning",
  });
  const script = Object.keys(result.metafile.outputs).find((f) => f.endsWith(".js"));
  const code = readFileSync(script, "utf8");
  const copies = marker(code) / coreMarkers;
  if (copies !== 1) throw new Error(`${name}: the bundle holds ${copies} copies of the core, not 1`);
  const inputs = Object.keys(result.metafile.inputs);
  if (!inputs.some((f) => f.includes(".tmp/e2e-hermetic/app/node_modules/@nestjs/observe-browser/dist/"))) {
    throw new Error(`${name}: the SDK did not come from the installed package`);
  }
  if (inputs.some((f) => /(^|\/)src\//.test(f) && !f.includes("node_modules"))) {
    throw new Error(`${name}: the bundle reached the SDK's sources`);
  }
  // The vue-router the page bundled, by the install its files came from:
  // one of them, the one the page asks for, its version kept for the specs.
  const routers = [...new Set(inputs.map((f) => /node_modules\/(vue-router[^/]*)\//.exec(f)?.[1]).filter(Boolean))];
  if (routers.length > 1) throw new Error(`${name}: the bundle holds ${routers.join(" and ")}`);
  const wanted = variants[name]?.alias?.["vue-router"];
  if (wanted && routers[0] !== wanted) throw new Error(`${name}: bundled ${routers[0] ?? "no vue-router"}, not ${wanted}`);
  const vueRouter = routers[0] && JSON.parse(readFileSync(join(repo, "node_modules", routers[0], "package.json"), "utf8")).version;
  cpSync(join(src, "index.html"), join(dest, "index.html"));
  // 3. The bundle's debug id, appended after its code: no line before it moves.
  execFileSync(process.execPath, [join(pkg, "dist/cli.cjs"), "sourcemaps", "inject", dest], { stdio: "ignore" });
  const file = join(repo, script);
  const { debugId } = JSON.parse(readFileSync(`${file}.map`, "utf8"));
  // Everything above the sourceMappingURL line, which stays last, is as esbuild wrote it.
  const above = code.slice(0, code.lastIndexOf("//# sourceMappingURL="));
  if (!debugId || !above || !readFileSync(file, "utf8").startsWith(above)) throw new Error(`${name}: debug id injection changed the bundle's code`);
  pages[name] = { html: join(dest, "index.html"), script: `/assets/${basename(script)}`, file, debugId, vueRouter };
}

// 4. Framework-mode apps.
for (const name of readdirSync(pagesDir)) {
  const src = join(pagesDir, name);
  if (!existsSync(join(src, "react-router.config.ts"))) continue;
  const root = join(app, name);
  cpSync(src, root, { recursive: true });
  try {
    execFileSync(process.execPath, [join(repo, "node_modules/@react-router/dev/bin.cjs"), "build"], { cwd: root, stdio: "pipe" });
  } catch (err) {
    // React Router's CLI can fail without a word (a basename that is not Vite's `base`): show what it said, if anything.
    process.stderr.write(`${err.stdout || ""}${err.stderr || ""}`);
    throw new Error(`${name}: react-router build failed (exit ${err.status}) in ${root}`);
  }
  const client = join(root, "build/client");
  if (!existsSync(join(client, "index.html"))) throw new Error(`${name}: react-router build wrote no build/client/index.html`);
  const assets = join(client, "assets");
  const scripts = readdirSync(assets).filter((f) => f.endsWith(".js"));
  const copies = scripts.reduce((n, f) => n + marker(readFileSync(join(assets, f), "utf8")), 0) / coreMarkers;
  if (copies !== 1) throw new Error(`${name}: the app's chunks hold ${copies} copies of the core, not 1`);
  const sources = scripts.flatMap((f) => {
    const map = join(assets, `${f}.map`);
    return existsSync(map) ? JSON.parse(readFileSync(map, "utf8")).sources.map((source) => resolve(assets, source)) : [];
  });
  if (!sources.some((f) => f.startsWith(join(pkg, "dist") + sep))) throw new Error(`${name}: the SDK did not come from the installed package`);
  if (sources.some((f) => f.startsWith(join(repo, "src") + sep))) throw new Error(`${name}: the build reached the SDK's sources`);
  // No single bundle, so no `script` or `file`: the page server serves `dir` under `/<name>/`.
  pages[name] = { html: join(client, "index.html"), dir: client, script: "", file: "", debugId: "" };
}

// 5. Next.js apps under `pages/` (a `next.config.mjs`), each built by Next's
//    own CLI from a copy next to the install, as the framework-mode apps are.
for (const name of readdirSync(pagesDir)) {
  const src = join(pagesDir, name);
  if (!existsSync(join(src, "next.config.mjs"))) continue;
  const root = join(app, name);
  cpSync(src, root, { recursive: true });
  // What `next build` and `next start` run with: no telemetry (nothing may
  // leave this machine), production whatever the test runner's NODE_ENV,
  // and the repository as the root the app's config reads.
  const env = { NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production", OBSERVE_E2E_ROOT: repo };
  const bin = join(repo, "node_modules/next/dist/bin/next");
  try {
    execFileSync(process.execPath, [bin, "build"], { cwd: root, stdio: "pipe", env: { ...process.env, ...env } });
  } catch (err) {
    process.stderr.write(`${err.stdout || ""}${err.stderr || ""}`);
    throw new Error(`${name}: next build failed (exit ${err.status}) in ${root}`);
  }
  const chunks = join(root, ".next/static");
  const under = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? under(join(dir, e.name)) : [join(dir, e.name)]));
  // One core per page: Next bundles its two routers apart, and a page is
  // one router's, so each router's entry chunks hold one copy and no other
  // chunk holds another.
  const coreIn = (files) => files.filter((f) => f.endsWith(".js")).reduce((n, f) => n + marker(readFileSync(f, "utf8")), 0) / coreMarkers;
  const built = JSON.parse(readFileSync(join(root, ".next/build-manifest.json"), "utf8"));
  const entries = { "App Router": built.rootMainFiles, "Pages Router": built.pages?.["/_app"] };
  for (const [router, files] of Object.entries(entries)) {
    const copies = coreIn((files || []).map((f) => join(root, ".next", f)));
    if (copies !== 1) throw new Error(`${name}: the ${router}'s entry chunks hold ${copies} copies of the core, not 1`);
  }
  const copies = coreIn(under(chunks));
  if (copies !== 2) throw new Error(`${name}: the app's chunks hold ${copies} copies of the core, not one for each of its two routers`);
  // Turbopack names a map by a hash of its own, and reads the maps of what
  // it bundles: the core's sources read as the repo's src/, where the
  // install's own maps point, though the code is the install's. The
  // adapter module is named as the file it is.
  const maps = () => under(chunks).filter((f) => f.endsWith(".js.map")).map((f) => JSON.parse(readFileSync(f, "utf8")));
  const adapter = relative(repo, join(pkg, "dist/next.js")).split(sep).join("/");
  if (!maps().some((map) => (map.sources || []).some((source) => source.endsWith(`/${adapter}`)))) {
    throw new Error(`${name}: the SDK did not come from the installed package`);
  }
  // Debug ids, as this package's docs say to add them after a Turbopack
  // build: the installed bin over the chunks `next start` will serve.
  execFileSync(process.execPath, [join(pkg, "dist/cli.cjs"), "sourcemaps", "inject", chunks], { stdio: "ignore" });
  const debugIds = maps().map((map) => map.debugId).filter(Boolean);
  if (!debugIds.length) throw new Error(`${name}: sourcemaps inject gave no chunk a debug id`);
  // No bundle and no files to serve: `next start` answers for it, started
  // once per run from what `next` holds here (harness/next.ts).
  pages[name] = { html: "", script: "", file: "", debugId: "", debugIds, next: { bin, cwd: root, env } };
}

writeFileSync(join(out, "manifest.json"), JSON.stringify({ version: manifest.version, pages }, null, 2));
console.log(`e2e build: ${NAME}@${manifest.version} installed in ${app}; pages ${Object.keys(pages).join(", ")}`);
