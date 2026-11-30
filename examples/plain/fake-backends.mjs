// Stand-ins for a local smoke test of the example, no Observe API needed:
//   - an ingest endpoint on INGEST_PORT (default 5181) that answers like
//     the API (202 + serverTime, CORS for the example's origin), prints
//     every beacon it receives and hands them all back on GET /__beacons
//     (for scripts/smoke-example.mjs to check);
//   - a backend on BACKEND_PORT (default 5182) whose CORS allows traceparent
//     and tracestate, which prints the trace headers each request carried,
//     and serves slow static assets on /slow/ (slow-asset.mjs).
//
//   node examples/plain/fake-backends.mjs
//   OBSERVE_ENDPOINT=http://localhost:5181 API_URL=http://localhost:5182 node examples/plain/serve.mjs
import { createServer } from "node:http";
import { serveSlowAsset } from "./slow-asset.mjs";

const ingestPort = Number(process.env.INGEST_PORT || 5181);
const backendPort = Number(process.env.BACKEND_PORT || 5182);

const cors = (req, res, extra = {}) => {
  res.setHeader("access-control-allow-origin", req.headers.origin || "*");
  res.setHeader("vary", "Origin");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
};

const beacons = [];

createServer((req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.method === "GET" && req.url === "/__beacons") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(beacons));
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    try {
      const beacon = JSON.parse(body);
      beacons.push(beacon);
      console.log(`[ingest] ${req.url} ${Buffer.byteLength(body)} B: ${beacon.views.length} views, ${beacon.errors.length} errors`);
      console.log(JSON.stringify(beacon));
    } catch {
      console.log(`[ingest] ${req.method} ${req.url} (not JSON)`);
    }
    res.writeHead(202, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, serverTime: new Date().toISOString() }));
  });
}).listen(ingestPort, "localhost", () => console.log(`fake ingest on http://localhost:${ingestPort}`));

createServer((req, res) => {
  cors(req, res, {
    "access-control-allow-headers": "traceparent, tracestate, content-type",
    "access-control-allow-methods": "GET, POST, PUT, DELETE",
  });
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (serveSlowAsset(req, res)) return;
  console.log(`[backend] ${req.method} ${req.url} traceparent=${req.headers.traceparent ?? "-"} tracestate=${req.headers.tracestate ?? "-"}`);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: req.url.split("/").pop(),
      traceparent: req.headers.traceparent ?? null,
      ...(req.url.startsWith("/api/products/") ? { image: "/slow/product.svg?ms=150" } : {}),
    }),
  );
}).listen(backendPort, "localhost", () => console.log(`fake backend on http://localhost:${backendPort}`));
