/**
 * Once per `npm run e2e`: build the package and the fixture pages
 * (build.mjs), then start one server per selected browser, which every test
 * file connects to - a browser process per run, a fresh context per test -
 * and one `next start` per Next.js app the build made, which every test's
 * page server passes that app's paths to.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrowserServer } from "playwright-core";
import type { TestProject } from "vitest/node";
import { LAUNCH, selectBrowsers, TYPES, type BrowserName } from "./harness/browsers";
import { startNext, type NextApp, type Upstream } from "./harness/next";

declare module "vitest" {
  export interface ProvidedContext {
    /** Browser name → the Playwright server's WebSocket endpoint. */
    browsers: Partial<Record<BrowserName, string>>;
    /** Page name → the origin of the server that answers for it (`next start`). */
    upstreams: Record<string, string>;
  }
}

export default async function setup(project: TestProject) {
  const names = selectBrowsers();
  execFileSync(process.execPath, [fileURLToPath(new URL("./build.mjs", import.meta.url))], { stdio: "inherit" });
  const manifest: { pages: Record<string, { next?: NextApp }> } = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../.tmp/e2e-hermetic/manifest.json", import.meta.url)), "utf8"),
  );
  const servers: BrowserServer[] = [];
  const endpoints: Partial<Record<BrowserName, string>> = {};
  const apps: Upstream[] = [];
  const upstreams: Record<string, string> = {};
  const close = () => Promise.all([...servers.map((s) => s.close()), ...apps.map((a) => a.close())]);
  // Every start is waited for, so one that fails leaves none of the others running.
  const started = await Promise.allSettled([
    ...names.map(async (name) => {
      const server = await TYPES[name].launchServer({ headless: true, ...LAUNCH[name] });
      servers.push(server);
      endpoints[name] = server.wsEndpoint();
    }),
    ...Object.entries(manifest.pages).map(async ([name, page]) => {
      if (!page.next) return;
      const app = await startNext(name, page.next);
      apps.push(app);
      upstreams[name] = app.origin;
    }),
  ]);
  const failed = started.find((s) => s.status === "rejected");
  if (failed) {
    await close();
    throw failed.reason;
  }
  console.log(`e2e browsers: ${names.join(", ")}`);
  project.provide("browsers", endpoints);
  project.provide("upstreams", upstreams);
  return async () => {
    await close();
  };
}
