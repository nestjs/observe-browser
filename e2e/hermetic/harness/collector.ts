/**
 * A fake Observe collector: `POST /browser/v1/<publicKey>`, answered the way
 * the API's browser ingest answers:
 *
 * - An unknown key answers 401 and an origin the key does not allow 403,
 *   both with `Access-Control-Allow-Origin: *`, so any page can read them:
 *   the SDK stops sending from the page.
 * - Past those, `Access-Control-Allow-Origin: <origin>` and `Vary: Origin`,
 *   no credentials, and no `Access-Control-Expose-Headers`: `Retry-After` is
 *   unreadable cross-origin, so only a reply's `pauseSeconds` can pause.
 * - A body over 64 KiB answers 413; one that is not JSON 400; otherwise 202
 *   `{ ok, serverTime }`, `sampleRate` only when lower than the beacon's `sr`.
 * - Every reply is `Cache-Control: no-cache`, never `no-store`: a page served
 *   no-store that read a no-store reply would lose the back/forward cache.
 *
 * Unlike the API it refuses nothing it can read: every beacon is validated
 * against the contract (validate.ts) and anything wrong is recorded as a
 * violation, which fails the test. So is a preflight, a missing `Origin`, a
 * content type other than `text/plain;charset=UTF-8`, any beacon carrying
 * one of the test's canaries (a secret the page holds), and a custom span
 * or a page load's crash entry accepted twice: the SDK sends each once.
 *
 * A test can make it answer otherwise: once (`replyOnce`) or for every
 * beacon (`defaults`) - a lower `sampleRate`, a `pauseSeconds`, 429, 401
 * (a key revoked while the page is open), 403 (as the API sends them, or
 * `unreadable`, as a proxy or load balancer without CORS would), 413, or a
 * clock that is off by `clockOffsetMs`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { closeAll, listen } from "./servers";
import { validateBeacon } from "./validate";

export const MAX_BEACON_BYTES = 64 * 1024;

export interface Beacon {
  v: number;
  sdk: string;
  rel?: string;
  env?: string;
  sid: string;
  uid?: string;
  sr: number;
  ua: { b: string; bv: string; os: string; dc: string };
  views: View[];
  errors: WireError[];
  /** Custom spans and crash entries, always sent, possibly empty. */
  spans: CustomSpan[];
  crashes: Crash[];
}

export interface View {
  id: string;
  rt: string;
  url: string;
  nav: string;
  at: string;
  vit?: Partial<Record<"lcp" | "inp" | "cls" | "fcp" | "ttfb", number>>;
  ld?: number;
  fm?: number;
  t?: Span[];
  ec?: number;
  va?: {
    inp?: { el?: string; it?: string; id: number; pd: number; pr: number; sc?: { u?: string; f?: string; d: number } };
    lcp?: { el?: string; u?: string; ttfb: number; rld: number; rlt: number; erd: number };
    cls?: { el: string };
  };
  a?: { n: string; k: string; so: number; d: number; sz?: number; rb?: 1 }[];
}

export interface Span {
  n: string;
  s: string;
  so: number;
  d: number;
  sc?: number;
  m?: string;
  h?: string;
  p: 0 | 1;
  tr?: string;
  ui?: string;
  /** An add-on's span: a click or key press, a long animation frame. */
  k?: "click" | "lf";
}

export interface CustomSpan {
  vid: string;
  s: string;
  pa?: string;
  n: string;
  op?: string;
  at: string;
  rt: string;
  so: number;
  d: number;
  f?: 1;
  fc?: string;
  tg?: Record<string, string | number | boolean>;
}

export interface Crash {
  lid: string;
  at: string;
}

export interface Frame {
  fn: string;
  u: string;
  l: number;
  c: number;
  di?: string;
}

export interface WireError {
  vid?: string;
  cls: string;
  msg: string;
  st?: string;
  fr?: Frame[];
  h: boolean;
  at: string;
  rt?: string;
  tg?: Record<string, string>;
  bc?: { k: string; o: number; m: string; sc?: number; d?: number; lv?: string }[];
  cz?: { cls: string; msg: string; st?: string; fr?: Frame[] }[];
  url?: string;
  ref?: string;
  ex?: Record<string, string | number | boolean>;
}

export interface Received {
  seq: number;
  /** When the request (its body) had arrived, epoch ms. */
  at: number;
  method: string;
  path: string;
  origin?: string;
  contentType?: string;
  /** `Sec-Fetch-Mode`: `no-cors` for sendBeacon's text body, `cors` for the SDK's fetch. */
  mode?: string;
  bytes: number;
  raw?: string;
  beacon?: Beacon;
  status: number;
  reply?: Record<string, unknown>;
  problems: string[];
  /**
   * The same bytes as an earlier beacon (its `seq`), within 5 s. Left out of
   * `accepted()`; the fixture fails the test unless the page made a single
   * sendBeacon call that the browser delivered twice, as Playwright's
   * Firefox now and then does for a page being reloaded.
   */
  duplicate?: number;
}

export interface Reply {
  status?: 202 | 401 | 403 | 413 | 429 | 500;
  /** Sent with a 202 or 429 when lower than the beacon's `sr` (or always, with `force`). */
  sampleRate?: number;
  force?: boolean;
  pauseSeconds?: number;
  /** A 401 or 403 without the API's CORS header: the page cannot read it. */
  unreadable?: boolean;
}

export interface CollectorOptions {
  publicKey: string;
  allowedOrigins: string[];
  /** Strings no beacon may contain, anywhere. */
  canaries?: string[];
  allowOtelIds?: boolean;
}

export interface Collector {
  url: string;
  ingest: string;
  received: Received[];
  /** The answer to every beacon no `replyOnce` is queued for. */
  defaults: Reply & { clockOffsetMs: number };
  replyOnce(reply: Reply): void;
  /** Beacons answered 202, in arrival order, each once (see `Received.duplicate`). */
  accepted(): Beacon[];
  views(): View[];
  errors(): WireError[];
  spans(): CustomSpan[];
  crashes(): Crash[];
  violations(): string[];
  waitFor<T>(what: string, fn: () => T | undefined | null | false | 0 | "", timeout?: number): Promise<T>;
  close(): Promise<void>;
}

/** What the API sends with a 401 or 403: any page may read the refusal. */
const REFUSAL_CORS = { "access-control-allow-origin": "*", vary: "Origin" };

export async function startCollector(opts: CollectorOptions): Promise<Collector> {
  const received: Received[] = [];
  const once: Reply[] = [];
  const defaults: Collector["defaults"] = { clockOffsetMs: 0 };
  const pageOrigin = opts.allowedOrigins[0];

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const r: Received = {
      seq: received.length,
      at: Date.now(),
      method: req.method!,
      path: req.url!,
      origin: req.headers.origin,
      contentType: req.headers["content-type"],
      mode: req.headers["sec-fetch-mode"] as string | undefined,
      bytes: 0,
      status: 0,
      problems: [],
    };
    received.push(r);
    const answer = (status: number, body: Record<string, unknown> | null, headers: Record<string, string> = {}) => {
      r.status = status;
      if (body) r.reply = body;
      res.writeHead(status, { "cache-control": "no-cache", ...(body ? { "content-type": "application/json" } : {}), ...headers });
      res.end(body ? JSON.stringify(body) : undefined);
    };
    const origin = r.origin;
    if (!origin) r.problems.push("no Origin header: the API answers 403");
    const allowed = !!origin && opts.allowedOrigins.includes(origin);
    const cors: Record<string, string> = allowed ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
    const match = /^\/browser\/v1\/([^/?]+)\/?$/.exec(req.url!);
    if (!match) {
      r.problems.push(`${req.method} ${req.url}: not the ingest path`);
      return answer(404, { ok: false, message: "Not found" });
    }
    if (match[1] !== opts.publicKey) {
      r.problems.push(`unknown key ${match[1]}`);
      return answer(401, { ok: false, message: "Unknown or revoked key" }, REFUSAL_CORS);
    }
    if (!allowed) {
      if (origin) r.problems.push(`origin ${origin} not allowed`);
      return answer(403, { ok: false, message: "Origin not allowed for this key" }, REFUSAL_CORS);
    }
    if (req.method === "OPTIONS") {
      r.problems.push("a preflight: a text/plain beacon needs none");
      return answer(204, null, { ...cors, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" });
    }
    if (req.method !== "POST") {
      r.problems.push(`${req.method}, not POST`);
      return answer(405, { ok: false }, cors);
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      r.at = Date.now();
      const raw = Buffer.concat(chunks);
      r.bytes = raw.length;
      if (!/^text\/plain;\s*charset=utf-8$/i.test(r.contentType || "")) {
        r.problems.push(`content-type ${JSON.stringify(r.contentType)}, not text/plain;charset=UTF-8`);
      }
      if (r.bytes > MAX_BEACON_BYTES) {
        r.problems.push(`${r.bytes} B, over 64 KiB`);
        return answer(413, { ok: false, message: "Beacon over 64 KiB" }, cors);
      }
      const text = raw.toString("utf8");
      const twin = received.find((x) => x !== r && x.raw === text && r.at - x.at < 5000);
      if (twin) r.duplicate = twin.seq;
      r.raw = text;
      try {
        r.beacon = JSON.parse(text);
      } catch {
        r.problems.push("body is not JSON");
        return answer(400, { ok: false, message: "Body is not JSON." }, cors);
      }
      const serverNow = Date.now() + defaults.clockOffsetMs;
      r.problems.push(...validateBeacon(r.beacon, { pageOrigin, serverNow, allowOtelIds: opts.allowOtelIds }));
      for (const canary of opts.canaries || []) {
        if (text.includes(canary)) r.problems.push(`carries the canary ${canary} at …${text.slice(Math.max(0, text.indexOf(canary) - 60), text.indexOf(canary) + 20)}…`);
      }
      const plan: Reply = once.shift() ?? defaults;
      const serverTime = new Date(serverNow).toISOString();
      const sr = r.beacon?.sr ?? 1;
      const rate = plan.sampleRate !== undefined && (plan.force || plan.sampleRate < sr) ? { sampleRate: plan.sampleRate } : {};
      const pause = plan.pauseSeconds ? { pauseSeconds: plan.pauseSeconds } : {};
      switch (plan.status ?? 202) {
        case 429:
          return answer(429, { ok: false, serverTime, ...pause, ...rate }, { ...cors, "retry-after": String(plan.pauseSeconds ?? 60) });
        case 401:
          return answer(401, { ok: false, message: "Unknown or revoked key" }, plan.unreadable ? {} : REFUSAL_CORS);
        case 403:
          return answer(403, { ok: false, message: "Origin not allowed for this key" }, plan.unreadable ? {} : REFUSAL_CORS);
        case 413:
          return answer(413, { ok: false, message: "Beacon over 64 KiB" }, cors);
        case 500:
          return answer(500, { ok: false }, cors);
        default:
          return answer(202, { ok: true, serverTime, ...rate, ...pause }, cors);
      }
    });
  };

  const servers = await listen(handler);
  const url = `http://127.0.0.1:${(servers[0].address() as AddressInfo).port}`;
  const accepted = () => received.filter((r) => r.status === 202 && r.beacon && r.duplicate === undefined).map((r) => r.beacon!);
  return {
    url,
    ingest: `${url}/browser/v1/${opts.publicKey}`,
    received,
    defaults,
    replyOnce: (reply) => void once.push(reply),
    accepted,
    views: () => accepted().flatMap((b) => b.views || []),
    errors: () => accepted().flatMap((b) => b.errors || []),
    spans: () => accepted().flatMap((b) => b.spans || []),
    crashes: () => accepted().flatMap((b) => b.crashes || []),
    violations: () => {
      const problems = received.flatMap((r) => r.problems.map((p) => `beacon #${r.seq} (${r.method}, ${r.bytes} B): ${p}`));
      // Each is stored once per copy: one of each is sent.
      const twice = (what: string, ids: string[]) =>
        ids.filter((id, i) => ids.indexOf(id) !== i).map((id) => `${what} ${id} accepted more than once`);
      const beacons = accepted();
      problems.push(
        ...twice("custom span", beacons.flatMap((b) => (b.spans || []).map((s) => s.s))),
        ...twice("crash entry for page load", beacons.flatMap((b) => (b.crashes || []).map((c) => c.lid))),
      );
      return problems;
    },
    async waitFor(what, fn, timeout = 15_000) {
      const until = Date.now() + timeout;
      for (;;) {
        const value = fn();
        if (value) return value;
        if (Date.now() > until) {
          const seen = received.map((r) => `#${r.seq} ${r.method} ${r.status} ${r.bytes} B: ${r.beacon ? `${r.beacon.views?.length} views [${r.beacon.views?.map((v) => `${v.nav} ${v.rt}`).join(", ")}], ${r.beacon.errors?.length} errors, ${r.beacon.spans?.length} spans, ${r.beacon.crashes?.length} crashes` : "-"}`);
          throw new Error(`timed out after ${timeout} ms waiting for ${what}; the collector got:\n  ${seen.join("\n  ") || "nothing"}`);
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    },
    close: () => closeAll(servers),
  };
}
