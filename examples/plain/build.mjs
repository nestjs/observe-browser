// Builds the example into examples/plain/dist: one hashed, minified bundle
// of the SDK (from src, so it is always the current code), the page and its
// stylesheet, with a source map beside the bundle for `observe-browser
// sourcemaps upload`. Debug ids are injected into the bundle and its map, as
// `observe-browser sourcemaps inject` does (the same code, from src).
//
//   RELEASE=<rel> node examples/plain/build.mjs     (default: git short SHA)
//
// EXAMPLE_DIST=<absolute dir> builds there instead (serve.mjs reads the same
// variable), so a run can leave examples/plain/dist alone for whoever else is
// serving it. The directory is replaced, so it must not exist yet, be empty,
// or hold an earlier build of this example (its release.txt).
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const { version } = JSON.parse(readFileSync(here("../../package.json"), "utf8"));
let release = process.env.RELEASE;
if (!release) {
  try {
    release = execSync("git rev-parse --short HEAD", { cwd: here("."), encoding: "utf8" }).trim();
  } catch {
    release = "dev";
  }
}

const custom = process.env.EXAMPLE_DIST;
if (custom && !isAbsolute(custom)) {
  console.error(`EXAMPLE_DIST must be an absolute path, not "${custom}".`);
  process.exit(1);
}
if (custom && existsSync(custom) && readdirSync(custom).length > 0 && !existsSync(join(custom, "release.txt"))) {
  console.error(`EXAMPLE_DIST "${custom}" is not empty and holds no build of this example: refusing to replace it.`);
  process.exit(1);
}
const out = custom || here("./dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const result = await build({
  entryPoints: { main: here("./main.ts") },
  bundle: true,
  minify: true,
  sourcemap: true,
  format: "esm",
  target: "es2020",
  outdir: out,
  entryNames: "assets/[name]-[hash]",
  metafile: true,
  alias: {
    "@nestjs/observe-browser/addons": here("../../src/addons/index.ts"),
    "@nestjs/observe-browser": here("../../src/index.ts"),
  },
  define: { __SDK_VERSION__: JSON.stringify(version), __RELEASE__: JSON.stringify(release) },
  logLevel: "warning",
});

const script = Object.keys(result.metafile.outputs).find((f) => f.endsWith(".js"));
const name = basename(script);

// Debug ids, by the CLI's own injector from src, bundled here: this runs with
// no `npm run build` before it, so there may be no dist/cli.cjs.
const injector = await build({
  entryPoints: [here("../../src/cli/inject.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  write: false,
  logLevel: "warning",
});
const { injectDebugIds } = await import(`data:text/javascript;base64,${Buffer.from(injector.outputFiles[0].text).toString("base64")}`);
const { injected } = await injectDebugIds(out);
if (injected.length !== 1) throw new Error(`expected the one bundle injected with a debug id, got ${injected.join(", ") || "none"}`);
const { debugId } = JSON.parse(readFileSync(`${script}.map`, "utf8"));
writeFileSync(
  `${out}/index.html`,
  readFileSync(here("./index.html"), "utf8").replace("{{script}}", `/assets/${name}`),
);
writeFileSync(`${out}/release.txt`, `${release}\n`);
copyFileSync(here("./site.css"), `${out}/site.css`);
console.log(`built ${custom || "examples/plain/dist"}: assets/${name} (+ .map), release ${release}, debug id ${debugId}`);
