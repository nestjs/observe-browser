// Checks the built package as a consumer sees it, through its own name and
// `exports` map:
//   - `.` loads as ESM and CJS, and both give the same `observe` (one per page);
//   - no adapter carries a copy of the core: each imports the package by name;
//   - the React, Next, React Router and TanStack Router entries are client
//     modules ("use client"), and the router adapters each import only their
//     own router;
//   - every entry's types resolve from a project that imports the package by
//     name, under each `moduleResolution` an app may have: `bundler`,
//     `node16`, and the legacy `node`, which reads `typesVersions`;
//   - the bin runs, and uploads a source map to a local fake API.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const esm = await import("@nestjs/observe-browser");
const cjs = require("@nestjs/observe-browser");
const api = ["init", "setUser", "captureError", "setRoute", "span", "startSpan", "addBreadcrumb", "currentTraceId", "consent", "flush", "close"];
check(api.every((m) => typeof esm.observe[m] === "function"), "ESM `.` exports observe with its methods");
check(cjs.observe === esm.observe, "CJS and ESM builds share one observe instance");

const adapters = ["angular", "react", "next", "react-router", "tanstack-router"];
for (const entry of adapters) {
  for (const file of [`dist/${entry}.js`, `dist/${entry}.cjs`]) {
    const code = readFileSync(file, "utf8");
    check(/["']@nestjs\/observe-browser["']/.test(code) && !code.includes("observe=b1") && !code.includes("/browser/v1/"), `${file} imports the core by name, bundles no copy`);
    if (entry !== "angular") check(code.startsWith('"use client";'), `${file} is a client module`);
  }
}
// `./react` reads a data router by its shape and imports no router at all; each
// router adapter imports its own router, never the other one.
const imports = (file) => [...readFileSync(file, "utf8").matchAll(/(?:from\s*|require\()\s*["']([^"']+)["']/g)].map((m) => m[1]);
for (const [entry, allowed] of [
  ["react", ["react", "@nestjs/observe-browser"]],
  ["react-router", ["react", "react-router", "@nestjs/observe-browser"]],
  ["tanstack-router", ["react", "@nestjs/observe-browser"]],
]) {
  for (const file of [`dist/${entry}.js`, `dist/${entry}.cjs`]) {
    const found = [...new Set(imports(file))];
    check(found.length > 0 && found.every((name) => allowed.includes(name)), `${file} imports only ${allowed.join(", ")} (${found.join(", ")})`);
  }
}
// The add-ons reach the core through init's hub: no copy of it, and no import of it either.
for (const file of ["dist/addons.js", "dist/addons.cjs"]) {
  const code = readFileSync(file, "utf8");
  check(!code.includes("observe=b1") && !code.includes("/browser/v1/") && !code.includes("__observeDebugIds"), `${file} bundles no copy of the core`);
}
const addons = await import("@nestjs/observe-browser/addons");
const addonsCjs = require("@nestjs/observe-browser/addons");
check(
  ["failedRequests", "clickSpans", "longFrames", "errorData"].every((name) => typeof addons[name] === "function" && typeof addonsCjs[name] === "function"),
  "./addons (ESM and CJS) exports failedRequests, clickSpans, longFrames and errorData",
);
check(addons.failedRequests().name === "failedRequests" && typeof addons.clickSpans().setup === "function", "an add-on is an integration init() takes");

await import("@angular/compiler");
for (const entry of adapters) {
  const mod = await import(`@nestjs/observe-browser/${entry}`);
  check(mod.observe === esm.observe, `./${entry} (ESM) reaches the same observe`);
}
for (const [entry, exports] of [
  ["react", ["withObserveRouter", "ObserveErrorBoundary", "observeRootErrorHandlers"]],
  ["react-router", ["ObserveRoutes", "Routes", "useRoutes", "useObserveRouteError"]],
  ["tanstack-router", ["withObserveRouter", "observeOnCatch", "useObserveError"]],
]) {
  const esmMod = await import(`@nestjs/observe-browser/${entry}`);
  const cjsMod = require(`@nestjs/observe-browser/${entry}`);
  check(
    cjsMod.observe === esm.observe && exports.every((name) => typeof esmMod[name] === "function" && typeof cjsMod[name] === "function"),
    `./${entry} (ESM and CJS) exports ${exports.join(", ")}, on the same observe`,
  );
}

// The Vue plugin: the core by name, and vue-router left to the app (an optional peer).
for (const file of ["dist/vue.js", "dist/vue.cjs"]) {
  const code = readFileSync(file, "utf8");
  check(/["']@nestjs\/observe-browser["']/.test(code) && !code.includes("observe=b1") && !code.includes("/browser/v1/"), `${file} imports the core by name, bundles no copy`);
  check(!/["']vue-router["']/.test(code), `${file} imports no vue-router`);
}
const vue = await import("@nestjs/observe-browser/vue");
const vueCjs = require("@nestjs/observe-browser/vue");
check(
  vue.observe === esm.observe &&
    vueCjs.observe === esm.observe &&
    typeof vue.observePlugin.install === "function" &&
    vueCjs.routeTemplateOf({ matched: [{ path: "/:pathMatch(.*)*" }] }) === "/:pathMatch*",
  "./vue (ESM and CJS) reaches the same observe, with observePlugin and routeTemplateOf",
);

// The bundler plugins, as vite.config and webpack.config load them (ESM and CJS).
for (const entry of ["vite", "webpack"]) {
  const mod = await import(`@nestjs/observe-browser/${entry}`);
  const cjs = require(`@nestjs/observe-browser/${entry}`);
  const plugin = mod.observeSourceMaps({ release: "dist-check" });
  check(
    typeof cjs.observeSourceMaps === "function" && (entry === "vite" ? plugin.name === "observe-source-maps" && typeof plugin.writeBundle === "function" : typeof plugin.apply === "function"),
    `./${entry} (ESM and CJS) exports observeSourceMaps`,
  );
  check(!readFileSync(`dist/${entry}.js`, "utf8").includes("observe=b1"), `dist/${entry}.js carries no browser core`);
}

// Types, as a consumer's compiler finds them. A project under .tmp/ (so the
// frameworks' own types come from this repo's node_modules) has the package
// installed by a link, and one file that imports from every entry. Library
// files are not checked themselves: whether a framework's own types resolve
// under the legacy `node` resolution is that framework's business - Angular
// 22's and React Router 8's do not - but every entry of this package must be
// found, or the import is the error.
const project = join(".tmp", "types-check");
rmSync(project, { recursive: true, force: true });
mkdirSync(join(project, "node_modules", "@nestjs"), { recursive: true });
symlinkSync(process.cwd(), join(project, "node_modules", "@nestjs", "observe-browser"), "dir");
writeFileSync(
  join(project, "use.ts"),
  `import { observe, type ObserveOptions, type ObserveEvent } from "@nestjs/observe-browser";
import { provideObserve } from "@nestjs/observe-browser/angular";
import { ObserveErrorBoundary, withObserveRouter } from "@nestjs/observe-browser/react";
import { ObserveRoutes, Routes } from "@nestjs/observe-browser/react-router";
import { observeOnCatch } from "@nestjs/observe-browser/tanstack-router";
import { initObserve } from "@nestjs/observe-browser/next";
import { observePlugin } from "@nestjs/observe-browser/vue";
import { failedRequests, longFrames } from "@nestjs/observe-browser/addons";
import { observeSourceMaps as vite } from "@nestjs/observe-browser/vite";
import { observeSourceMaps as webpack } from "@nestjs/observe-browser/webpack";

const options: ObserveOptions = { publicKey: "pk_x", integrations: [failedRequests(), longFrames({ minDurationMs: 100 })] };
observe.init(options);
export const hook = (event: ObserveEvent) => (event.type === "view" ? event.view.route : event.error.message);
export const all = [provideObserve, ObserveErrorBoundary, withObserveRouter, ObserveRoutes, Routes, observeOnCatch, initObserve, observePlugin, vite, webpack];
`,
);
for (const [moduleResolution, module] of [
  ["bundler", "esnext"],
  ["node16", "node16"],
  ["node10", "commonjs"],
]) {
  writeFileSync(
    join(project, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { target: "ES2022", module, moduleResolution, strict: true, noEmit: true, skipLibCheck: true, lib: ["ES2022", "DOM"], types: [], jsx: "react-jsx", ignoreDeprecations: "5.0" },
      files: ["use.ts"],
    }),
  );
  const tsc = spawnSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", project], { encoding: "utf8" });
  const errors = (tsc.stdout + tsc.stderr).split("\n").filter((line) => /error TS/.test(line));
  check(tsc.status === 0, `every entry's types resolve under moduleResolution ${moduleResolution}${errors.length ? `: ${errors[0].slice(0, 160)}` : ""}`);
}
rmSync(project, { recursive: true, force: true });

// The bin, end to end against a fake API.
const help = spawnSync(process.execPath, ["dist/cli.cjs", "--help"], { encoding: "utf8" });
check(help.status === 0 && help.stdout.includes("sourcemaps upload") && help.stdout.includes("sourcemaps inject"), "bin prints its usage");

const received = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    received.push({ method: req.method, url: req.url, token: req.headers["x-observe-upload-token"], body });
    if (req.method === "POST") {
      const { files } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ uploads: files.map((f) => ({ name: f.name, url: `http://127.0.0.1:${server.address().port}/put/${f.name}` })) }));
    }
    res.end();
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const dir = mkdtempSync(join(tmpdir(), "observe-browser-dist-"));
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "assets", "main-ABC.js"), "console.log(1);\n//# sourceMappingURL=main-ABC.js.map\n");
writeFileSync(join(dir, "assets", "main-ABC.js.map"), '{"version":3}');
const inject = spawnSync(process.execPath, ["dist/cli.cjs", "sourcemaps", "inject", dir], { encoding: "utf8" });
const injected = readFileSync(join(dir, "assets", "main-ABC.js"), "utf8");
const debugId = JSON.parse(readFileSync(join(dir, "assets", "main-ABC.js.map"), "utf8")).debugId;
check(
  inject.status === 0 && /^[0-9a-f-]{36}$/.test(debugId) && injected.includes(`//# debugId=${debugId}\n//# sourceMappingURL=main-ABC.js.map`),
  `bin injects debug ids (${inject.stdout.trim()})`,
);
const run = await new Promise((done) => {
  const child = require("node:child_process").spawn(
    process.execPath,
    ["dist/cli.cjs", "sourcemaps", "upload", dir, "--release", "dist-check", "--url-prefix", "~/"],
    { env: { ...process.env, OBSERVE_UPLOAD_TOKEN: "ut_check", OBSERVE_ENDPOINT: `http://127.0.0.1:${server.address().port}` } },
  );
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.on("close", (status) => done({ status, out }));
});
server.close();
rmSync(dir, { recursive: true, force: true });
check(
  run.status === 0 &&
    received[0]?.token === "ut_check" &&
    JSON.parse(received[0].body).files[0].name === "assets/main-ABC.js.map" &&
    JSON.parse(received[0].body).files[0].debugId === debugId &&
    received[1]?.method === "PUT" &&
    JSON.parse(received[1].body).debugId === debugId,
  `bin uploads a source map with its debug id (${run.out.trim()})`,
);

console.log(failures ? `\n${failures} check(s) failed` : "\nall dist checks passed");
process.exit(failures ? 1 : 0);
