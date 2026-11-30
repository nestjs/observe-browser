// Serves examples/plain/dist on a fixed origin, because a browser key's
// allowedOrigins must list it:
//
//   OBSERVE_PUBLIC_KEY=pk_… OBSERVE_ENDPOINT=http://localhost:3000 \
//   [API_URL=http://localhost:3001 | API_TARGET=http://localhost:3001] \
//   [PORT=5180] node examples/plain/serve.mjs
//
// - /config.js hands the page its public key, ingest endpoint and API URL.
// - API_URL: the page calls that backend cross-origin (it is added to
//   tracePropagationTargets; its CORS must allow traceparent, tracestate).
// - API_TARGET: /api/* is proxied there, so the backend is same-origin.
// - /slow/* answers late with a small asset (slow-asset.mjs), for a page
//   whose backend is same-origin.
// - /flaky/* answers 503: the failing request the failedRequests add-on
//   reports, on this server so no backend records it.
// - Any other path without a file falls back to index.html (pushState routes).
// - EXAMPLE_DIST=<absolute dir> serves a build made there (see build.mjs).
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serveSlowAsset } from "./slow-asset.mjs";

const root = process.env.EXAMPLE_DIST
  ? resolve(process.env.EXAMPLE_DIST)
  : fileURLToPath(new URL("./dist", import.meta.url));
const port = Number(process.env.PORT || 5180);
const target = process.env.API_TARGET ? new URL(process.env.API_TARGET) : undefined;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json", ".txt": "text/plain" };

if (!existsSync(join(root, "index.html"))) {
  console.error(`${root} holds no build: run \`npm run example:build\` first.`);
  process.exit(1);
}

const config = {
  publicKey: process.env.OBSERVE_PUBLIC_KEY || "pk_missing",
  endpoint: process.env.OBSERVE_ENDPOINT || "http://localhost:3000",
  apiUrl: process.env.API_URL || "",
};

createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/config.js") {
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    return res.end(`window.OBSERVE_EXAMPLE = ${JSON.stringify(config)};`);
  }
  if (serveSlowAsset(req, res)) return;
  if (url.pathname.startsWith("/flaky/")) {
    res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(JSON.stringify({ message: "Service unavailable" }));
  }
  if (target && url.pathname.startsWith("/api/")) {
    const upstream = request(
      { hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", (err) => {
      res.writeHead(502, { "content-type": "text/plain" });
      res.end(`proxy error: ${err.message}`);
    });
    return req.pipe(upstream);
  }
  let file = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(root, "index.html");
  }
  res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(res);
}).listen(port, "localhost", () => {
  console.log(`example on http://localhost:${port} (key ${config.publicKey}, endpoint ${config.endpoint}${target ? `, /api -> ${target.origin}` : ""}${config.apiUrl ? `, api ${config.apiUrl}` : ""})`);
});
