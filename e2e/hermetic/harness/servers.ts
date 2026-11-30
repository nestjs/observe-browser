/**
 * The page's servers, each a fresh one per test on a free port:
 *
 * - the **page server** (same origin as the page): the fixture pages and
 *   their bundles, `/blank` to leave to, and the same `/api` and `/slow`
 *   routes as a backend has; an app with a server of its own (Next.js) is
 *   reached through it too, its paths passed on to that server;
 * - the **backend** (another origin, a propagation target): `/api/*`, with
 *   CORS that allows `traceparent` and `tracestate`, and `/slow/*` assets;
 * - a **third party** (another host name, `localhost`, never a target): the
 *   same routes, but its CORS allows no trace headers - a request that
 *   carried one would fail its preflight, so preflights are recorded too.
 *
 * Every request is recorded with the trace headers it carried.
 */
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";

export interface Hit {
  at: number;
  method: string;
  path: string;
  query: string;
  origin?: string;
  traceparent?: string;
  tracestate?: string;
  /** An OPTIONS request's `Access-Control-Request-Headers`, lowercased. */
  preflight?: string[];
}

export interface TestServer {
  /** `http://127.0.0.1:<port>`, or `http://localhost:<port>` for a third party. */
  origin: string;
  hits: Hit[];
  /** Requests to `/api/*` (not preflights). */
  api(): Hit[];
  preflights(): Hit[];
  close(): Promise<void>;
}

export interface Pages {
  /** Per page its HTML and bundle, or for a built app (React Router's framework build) the directory it serves. */
  manifest: { pages: Record<string, { html: string; script: string; file: string; dir?: string }> };
  vars: Record<string, string>;
  /**
   * Pages another server answers for (a Next.js app's `next start`), by
   * name, each with that server's origin: everything under `/<name>` is
   * passed on to it.
   */
  upstreams?: Record<string, string>;
}

const TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
  ".json": "application/json",
};

interface Options {
  /** `localhost` makes it another host than the page's. */
  host?: "127.0.0.1" | "localhost";
  /** Whether its CORS lets a page send `traceparent` and `tracestate`. */
  traceHeaders?: boolean;
  pages?: Pages;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- a PNG of any size, for an image that can be the largest paint -----------

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
};
const pngs = new Map<string, Buffer>();
/**
 * An RGB PNG, `w` × `h`, of noise: Chrome leaves low-entropy images (a solid
 * colour compresses below 0.05 bits per pixel) out of LCP.
 */
export function png(w: number, h: number): Buffer {
  const key = `${w}x${h}`;
  if (!pngs.has(key)) {
    const raw = Buffer.alloc((1 + w * 3) * h);
    let seed = 0x9e3779b9;
    for (let i = 0; i < raw.length; i++) {
      if (i % (1 + w * 3) === 0) continue; // each row's filter byte: none
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      raw[i] = seed & 0xff;
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr.set([8, 2, 0, 0, 0], 8);
    pngs.set(
      key,
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        chunk("IDAT", deflateSync(raw, { level: 1 })),
        chunk("IEND", Buffer.alloc(0)),
      ]),
    );
  }
  return pngs.get(key)!;
}

// --- routes ------------------------------------------------------------------

const SLOW: Record<string, [string, (q: URLSearchParams) => string | Buffer]> = {
  js: ["text/javascript", (q) => `window.__slow = (window.__slow || []).concat(${JSON.stringify(q.get("name") || "js")});\n`],
  css: ["text/css", () => ".slow-asset { color: inherit; }\n"],
  png: ["image/png", (q) => png(Math.min(2000, Number(q.get("w") || 1)), Math.min(2000, Number(q.get("h") || 1)))],
};

/** `/slow/<name>.<js|css|png>?ms=` answers after `ms` (default 300), readable and timed cross-origin. */
async function slow(url: URL, res: ServerResponse): Promise<void> {
  const ext = url.pathname.split(".").pop()!;
  const [type, body] = SLOW[ext] || SLOW.js;
  await sleep(Math.min(5000, Number(url.searchParams.get("ms") ?? 300)));
  const content = body(url.searchParams);
  res.writeHead(200, {
    "content-type": type,
    "content-length": Buffer.byteLength(content),
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "timing-allow-origin": "*",
  });
  res.end(content);
}

/**
 * Passes a request on to another server of this machine and its answer
 * back, as they are: the `Host` the browser sent, the status, the headers
 * and the body as it streams.
 */
function passOn(req: IncomingMessage, res: ServerResponse, origin: string): Promise<void> {
  return new Promise((resolve) => {
    const failed = (err: Error) => {
      if (res.headersSent) res.destroy(err);
      else res.writeHead(502, { "content-type": "text/plain" }).end(`e2e: ${origin} did not answer: ${err.message}`);
      resolve();
    };
    const out = request(new URL(req.url!, origin), { method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode || 502, answer.headers);
      answer.on("error", failed).pipe(res);
      res.on("close", resolve);
    });
    out.on("error", failed);
    req.pipe(out);
  });
}

const BLANK = "<!doctype html><html><head><meta charset=utf-8><title>blank</title></head><body><p id=left>left</p></body></html>";

export async function startServer(opts: Options = {}): Promise<TestServer> {
  const hits: Hit[] = [];
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url!, "http://server");
    const origin = req.headers.origin;
    const hit: Hit = {
      at: Date.now(),
      method: req.method!,
      path: url.pathname,
      query: url.search,
      origin,
      traceparent: req.headers.traceparent as string | undefined,
      tracestate: req.headers.tracestate as string | undefined,
    };
    if (req.method === "OPTIONS") {
      hit.preflight = String(req.headers["access-control-request-headers"] || "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      hits.push(hit);
      res.writeHead(204, {
        "access-control-allow-origin": origin || "*",
        "access-control-allow-methods": "GET, POST, PUT, DELETE",
        "access-control-allow-headers": opts.traceHeaders ? "traceparent, tracestate, content-type" : "content-type",
        "access-control-max-age": "0",
        vary: "Origin",
      });
      return res.end();
    }
    if (url.pathname.startsWith("/slow/")) return slow(url, res);
    if (url.pathname.startsWith("/api/")) {
      hits.push(hit);
      await sleep(Math.min(5000, Number(url.searchParams.get("ms") || 0)));
      const status = Number(url.searchParams.get("status") || 200);
      res.writeHead(status, {
        "content-type": "application/json",
        "access-control-allow-origin": origin || "*",
        "timing-allow-origin": "*",
        vary: "Origin",
      });
      return res.end(JSON.stringify({ path: url.pathname, traceparent: hit.traceparent ?? null }));
    }
    const pages = opts.pages;
    if (!pages) {
      res.writeHead(404).end();
      return;
    }
    if (url.pathname === "/blank") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(BLANK);
    }
    const [, app, under] = url.pathname.split("/");
    // An app with a server of its own (Next.js): its pages, chunks and data requests alike.
    if (pages.upstreams && Object.hasOwn(pages.upstreams, app)) return passOn(req, res, pages.upstreams[app]);
    // A built app's own files (React Router's framework build): /<name>/assets/… from its directory.
    const built = under === "assets" && Object.hasOwn(pages.manifest.pages, app) ? pages.manifest.pages[app].dir : undefined;
    if (built) {
      const file = normalize(join(built, url.pathname.slice(app.length + 2)));
      if (!file.startsWith(built + sep) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      return res.end(readFileSync(file));
    }
    if (url.pathname.startsWith("/assets/")) {
      const page = Object.values(pages.manifest.pages).find((p) => p.script === url.pathname || `${p.script}.map` === url.pathname);
      if (!page) return void res.writeHead(404).end();
      const file = url.pathname.endsWith(".map") ? `${page.file}.map` : page.file;
      res.writeHead(200, {
        "content-type": file.endsWith(".map") ? "application/json" : "text/javascript",
        "cache-control": "no-store",
      });
      return res.end(readFileSync(file));
    }
    if (url.pathname === "/favicon.ico") return void res.writeHead(204).end();
    // Any other path is a route of a page: the one its first segment names (/react/… the React app, /vue/… the Vue one), else the plain one.
    const first = url.pathname.split("/")[1];
    const page = pages.manifest.pages[Object.hasOwn(pages.manifest.pages, first) ? first : "plain"];
    const html = readFileSync(page.html, "utf8")
      .replaceAll("{{script}}", page.script)
      .replace(/\{\{(\w+)\}\}/g, (all, name) => pages.vars[name] ?? all);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
  };
  const servers = await listen((req, res) => {
    handler(req, res).catch((err) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(err));
    });
  }, opts.host === "localhost");
  const port = (servers[0].address() as AddressInfo).port;
  return {
    origin: `http://${opts.host || "127.0.0.1"}:${port}`,
    hits,
    api: () => hits.filter((h) => h.method !== "OPTIONS"),
    preflights: () => hits.filter((h) => h.method === "OPTIONS"),
    close: () => closeAll(servers),
  };
}

/**
 * Listens on a free port of 127.0.0.1 - and, for a server reached as
 * `localhost`, on the same port of ::1 too, so whichever address a browser
 * resolves `localhost` to reaches it.
 */
export async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void, both = false): Promise<Server[]> {
  for (let attempt = 0; ; attempt++) {
    const v4 = createServer(handler);
    await new Promise<void>((resolve, reject) => v4.once("error", reject).listen(0, "127.0.0.1", resolve));
    if (!both) return [v4];
    const port = (v4.address() as AddressInfo).port;
    const v6 = createServer(handler);
    const ok = await new Promise<boolean | "none">((resolve) =>
      v6
        .once("error", (err: NodeJS.ErrnoException) => resolve(err.code === "EADDRINUSE" ? false : "none"))
        .listen(port, "::1", () => resolve(true)),
    );
    if (ok === true) return [v4, v6];
    if (ok === "none") return [v4]; // no IPv6 loopback here: 127.0.0.1 it is
    await closeAll([v4]);
    if (attempt > 20) throw new Error("no free port pair on 127.0.0.1 and ::1");
  }
}

export async function closeAll(servers: Server[]): Promise<void> {
  await Promise.all(
    servers.map(
      (s) =>
        new Promise<void>((resolve) => {
          if (!s.listening) return resolve();
          s.close(() => resolve());
          s.closeAllConnections();
        }),
    ),
  );
}
