// The perf harness's two servers, on 127.0.0.1 and free ports:
//
// - the site: `/` (with `/sdk.js` when `?sdk=1`, `?sdk=dev` for the
//   unminified build), `/app.js`, `/blank` to leave to, `/api/*` answering
//   at once, and `/img/<n>.png?ms=` answering after `ms` (an asset). All
//   `no-cache`, so the back/forward cache may keep the page; `?ccns=1`
//   serves the page itself `no-store`, as many signed-in apps do. Under
//   `/adapters/<name>` it serves a framework's page instead (React, Vue,
//   Angular on zone.js), each a script of its own with the SDK bundled in;
// - a collector answering beacons the way the API does (`no-cache`;
//   `setNoStore(true)` answers `no-store`, which costs a no-store page its
//   place in the back/forward cache),
//   in one of a few modes: `ok` (202), `paused` (429 with an hour's
//   pauseSeconds), `refused` (403, readable), `slow` (202 after 3 s).
//   `down` is a port nothing listens on.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

/** The framework pages build.mjs bundles: `/adapters/<name>` and its script. */
export const ADAPTERS = ["react", "vue", "angular"];

/** A 1 x 1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const listen = (handler) =>
  new Promise((resolve) => {
    const server = createServer(handler);
    server.keepAliveTimeout = 1000;
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
const urlOf = (server) => `http://127.0.0.1:${server.address().port}`;
const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

const page = (sdk) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>observe-browser perf</title>
    <style>
      body { font: 14px system-ui, sans-serif; margin: 16px; }
      .bar { margin: 8px 0; }
      .btn { padding: 10px 20px; margin-right: 8px; }
      li { padding: 1px 0; }
    </style>
    ${sdk ? `<script src="/${sdk === "dev" ? "sdk.dev.js" : "sdk.js"}"></script>` : ""}
  </head>
  <body>
    <main id="app"></main>
    <script src="/app.js"></script>
  </body>
</html>`;

/** A framework's page: its roots, a field to type in that no framework listens on, and its one script. */
const adapterPage = (name) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>observe-browser perf: ${name}</title>
  </head>
  <body>
    <main id="app"></main>
    <app-root></app-root>
    <input id="field" />
    <script src="/adapters/${name}.js"></script>
  </body>
</html>`;

export async function startSite(dir) {
  const files = {
    "/sdk.js": readFileSync(join(dir, "sdk.js")),
    "/sdk.dev.js": readFileSync(join(dir, "sdk.dev.js")),
    "/app.js": readFileSync(join(dir, "app.js")),
  };
  for (const name of ADAPTERS) {
    const script = join(dir, "adapters", `${name}.js`);
    if (existsSync(script)) files[`/adapters/${name}.js`] = readFileSync(script);
  }
  const server = await listen((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const send = (status, type, body, cache = "no-cache") => {
      res.writeHead(status, { "content-type": type, "cache-control": cache });
      res.end(body);
    };
    if (files[u.pathname]) return send(200, "text/javascript", files[u.pathname]);
    if (u.pathname.startsWith("/api/")) return send(200, "application/json", '{"ok":true}');
    if (u.pathname.startsWith("/img/")) {
      const ms = Number(u.searchParams.get("ms") || 0);
      return void setTimeout(() => send(200, "image/png", PNG), ms);
    }
    if (u.pathname === "/blank") return send(200, "text/html", "<!doctype html><title>blank</title><p>left</p>");
    if (u.pathname === "/favicon.ico") return send(404, "text/plain", "");
    // A framework's page, at its base path and every route under it.
    const adapter = ADAPTERS.find((name) => u.pathname === `/adapters/${name}` || u.pathname.startsWith(`/adapters/${name}/`));
    if (adapter) return send(200, "text/html", adapterPage(adapter));
    // Every other path is the app: a reload of /v/12 is still the page.
    const sdk = u.searchParams.get("sdk");
    const html = page(sdk === "1" ? "min" : sdk === "dev" ? "dev" : "");
    return send(200, "text/html", html, u.searchParams.get("ccns") === "1" ? "no-store" : "no-cache");
  });
  return { url: urlOf(server), close: () => close(server) };
}

export async function startCollector() {
  const stats = { beacons: 0, bytes: 0, statuses: {} };
  const state = { mode: "ok", noStore: false };
  const server = await listen((req, res) => {
    const origin = req.headers.origin;
    const reply = (status, body, headers = {}) => {
      stats.statuses[status] = (stats.statuses[status] || 0) + 1;
      res.writeHead(status, { "content-type": "application/json", "cache-control": state.noStore ? "no-store" : "no-cache", ...headers });
      res.end(JSON.stringify(body));
    };
    const cors = origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
    let size = 0;
    req.on("data", (chunk) => (size += chunk.length));
    req.on("end", () => {
      stats.beacons++;
      stats.bytes += size;
      const serverTime = new Date().toISOString();
      switch (state.mode) {
        case "paused":
          return reply(429, { ok: false, serverTime, pauseSeconds: 3600 }, cors);
        case "refused":
          return reply(403, { ok: false, message: "Origin not allowed for this key" }, { "access-control-allow-origin": "*" });
        case "slow":
          return void setTimeout(() => reply(202, { ok: true, serverTime }, cors), 3000);
        default:
          return reply(202, { ok: true, serverTime }, cors);
      }
    });
  });
  return {
    url: urlOf(server),
    stats,
    setMode: (mode) => (state.mode = mode),
    setNoStore: (on) => (state.noStore = on),
    reset: () => Object.assign(stats, { beacons: 0, bytes: 0, statuses: {} }),
    close: () => close(server),
  };
}

/** A local port nothing listens on: a collector that is down. */
export async function deadEndpoint() {
  const server = await listen(() => {});
  const url = urlOf(server);
  await close(server);
  return url;
}
