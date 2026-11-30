/**
 * One test's world: a fresh collector, page server, backend and third party
 * on free ports, and a fresh browser context in which the fixture page gets
 * its options and a transport log before any of its own scripts run.
 *
 *   forEachBrowser("page load", (b) => {
 *     it("…", async () => {
 *       const t = await start(b, { options: { … } });
 *       await t.open("/orders/8812");
 *       …
 *     });
 *   });
 *
 * After each test the context and servers are closed, and any contract
 * violation the collector recorded fails the test. So does any request that
 * would leave this machine: the page's guard refuses sendBeacon, fetch and
 * XHR to another host before they are sent (the SDK's default endpoint is
 * the hosted production API), and a request seen on the network anyway
 * fails the test too.
 */
import type { Browser, BrowserContext, Page } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, inject } from "vitest";
import { CAPS, PROBE, TYPES, type BrowserName, type Caps } from "./browsers";
import { startCollector, type Collector } from "./collector";
import { startServer, type Pages, type TestServer } from "./servers";

/** `pk_` + 32 base62, as the API issues them. */
export const PUBLIC_KEY = "pk_" + "e2eHermetic".padEnd(32, "0");
/** A secret the page holds in URLs it loads and requests: no beacon may carry it. */
export const CANARY = "e2eCanary7f3a9c";
export const STORAGE_KEY = "observe.session";

/**
 * Whether a URL stays on this machine: a loopback host (127.0.0.1,
 * localhost, [::1]), or no host at all (data:, blob:, about:).
 */
export function onThisMachine(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return true;
    return /^(https?|wss?):$/.test(u.protocol) && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname);
  } catch {
    return false;
  }
}
const TRANSPORT_KEY = "__e2e.transport";

const manifest: Pages["manifest"] & { version: string; pages: Record<string, { debugId: string; debugIds?: string[]; vueRouter?: string }> } = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../.tmp/e2e-hermetic/manifest.json", import.meta.url)), "utf8"),
);
export const SDK_VERSION = manifest.version;
type PageName = "plain" | "react" | "vue" | "vue-router-5";
/** The bundle each page runs, as text: frames are checked against its lines. */
export const bundleOf = (page: PageName) => readFileSync(manifest.pages[page].file, "utf8");
export const scriptOf = (page: PageName) => manifest.pages[page].script;
/** The debug id `sourcemaps inject` gave the page's bundle at build time. */
export const debugIdOf = (page: PageName) => manifest.pages[page].debugId;
/** The debug ids `sourcemaps inject` gave the chunks of a built app (Next.js), one per chunk that has a map. */
export const debugIdsOf = (page: "next") => manifest.pages[page].debugIds ?? [];
/** The vue-router version a page bundled, as the build read it from the install. */
export const vueRouterOf = (page: PageName) => manifest.pages[page].vueRouter;

export interface BrowserHandle {
  name: BrowserName;
  caps: Caps;
  browser?: Browser;
  runs: Run[];
}

/** Which page runs is the path's: the one its first segment names (`/react…`, `/vue…`), any other path the plain one. */
export interface StartOptions {
  /** `observe.init` options, JSON; merged over the defaults below. */
  options?: Record<string, unknown>;
  /** JS run before the page's scripts, after `window.__E2E__` is set: for functions and RegExps. */
  script?: string;
  /** Leave `tracePropagationTargets` out, for the SDK's default (same origin). */
  defaultTargets?: boolean;
  /** Seeds sessionStorage's session once: `r` is the session's draw. */
  session?: { id?: string; r: number; sr: number };
  /** The plain page's add-ons from `@nestjs/observe-browser/addons`, by name, with their options. */
  addons?: Record<string, unknown>;
}

export interface TransportCall {
  via: "beacon" | "fetch";
  bytes: number;
  at: number;
  page: string;
  ok?: boolean;
  status?: number;
  error?: string;
  keepalive?: boolean;
  credentials?: string;
}

export interface Run {
  b: BrowserHandle;
  context: BrowserContext;
  page: Page;
  origin: string;
  api: string;
  third: string;
  collector: Collector;
  pageServer: TestServer;
  backend: TestServer;
  thirdParty: TestServer;
  /** What the page logged and threw, for a failure's report. */
  console: string[];
  /** Requests of the context's pages seen on the network to another machine: none may be. */
  leaks: string[];
  /** How many requests of the context's pages were seen on the network: the watch above works. */
  readonly seen: number;
  /** What the page's guard refused (`beacon|fetch|xhr <url>`), clearing the list. */
  takeRefused(): Promise<string[]>;
  /** Opens a page path, and waits for the app to have started the SDK and its layout to settle. */
  open(path?: string): Promise<void>;
  /** Reloads the page, waiting as `open` does. */
  reload(): Promise<void>;
  /** Navigates to /blank on the same origin: the SDK's page gets pagehide. */
  leave(): Promise<void>;
  /** `await observe.flush()` in the page. */
  flush(): Promise<void>;
  /** Every sendBeacon and fetch to the ingest endpoint since the context opened, across pages. */
  transport(): Promise<TransportCall[]>;
  /** The SDK's session as sessionStorage holds it. */
  session(): Promise<{ id: string; r: number; sr: number; off?: number; pu?: number } | null>;
  traceId(): Promise<string>;
  eval<T>(fn: string): Promise<T>;
  /** Requests from the page (`e2e.requests`), all settled: their statuses. */
  requests(list: PageRequest[]): Promise<{ status: number; error?: string }[]>;
  /** Waits until `e2e.marks[name]` is set: a handler ran. */
  marked(name: string): Promise<void>;
  /**
   * A real click on the plain page's button `#id`, returning once its
   * handler has run: Playwright's Firefox can resolve a click before the
   * page has handled it, and a flush() right after would overtake it.
   */
  tap(id: string): Promise<void>;
  close(): Promise<void>;
}

export interface PageRequest {
  via: "fetch" | "xhr";
  url: string;
  method?: string;
  headers?: Record<string, string>;
}

/** One describe block per selected browser, named after it, sharing that browser's server. */
export function forEachBrowser(title: string, body: (b: BrowserHandle) => void): void {
  for (const [name, endpoint] of Object.entries(inject("browsers")) as [BrowserName, string][]) {
    describe(`${name}: ${title}`, () => {
      const b: BrowserHandle = { name, caps: CAPS[name], runs: [] };
      beforeAll(async () => {
        b.browser = await TYPES[name].connect(endpoint);
      });
      afterAll(async () => {
        await b.browser?.close();
      });
      afterEach(async (ctx) => {
        const runs = b.runs.splice(0);
        const violations = runs.flatMap((r) => r.collector.violations());
        // The same bytes twice is the SDK's doing unless the page made one
        // sendBeacon call that the browser delivered twice (Playwright's
        // Firefox, now and then, for a page being reloaded).
        for (const r of runs) {
          const twins = r.collector.received.filter((x) => x.duplicate !== undefined);
          const calls = twins.length ? await r.transport().catch(() => [] as TransportCall[]) : [];
          for (const d of twins) {
            const sent = calls.filter((c) => c.bytes === d.bytes && c.via === (d.mode === "no-cors" ? "beacon" : "fetch"));
            if (d.mode === "no-cors" && sent.length === 1) {
              console.log(`[${name}] ${ctx.task.name}: the browser delivered one sendBeacon twice (beacons #${d.duplicate} and #${d.seq})`);
            } else {
              violations.push(`beacon #${d.seq}: the same bytes as #${d.duplicate}, from ${sent.length} ${d.mode === "no-cors" ? "sendBeacon" : "fetch"} call(s)`);
            }
          }
        }
        // Nothing may leave this machine: what the page's guard refused, and
        // anything that reached the network past it.
        for (const r of runs) {
          for (const leak of r.leaks) violations.push(`a request left this machine: ${leak}`);
          for (const refused of await r.takeRefused().catch(() => [] as string[])) {
            violations.push(`the page tried to reach another machine (refused): ${refused}`);
          }
        }
        if (ctx.task.result?.state === "fail" || violations.length) {
          for (const r of runs) {
            console.log(`[${name}] ${ctx.task.name}\n  page console:\n    ${r.console.join("\n    ") || "-"}`);
          }
        }
        if (process.env.E2E_DUMP) {
          // E2E_DUMP=<dir>: what each test's collector and backends received, as JSON.
          mkdirSync(process.env.E2E_DUMP, { recursive: true });
          const file = `${name}-${ctx.task.name}`.replace(/[^\w-]+/g, "-").slice(0, 120);
          const transport = await Promise.all(runs.map((r) => r.transport().catch(() => null)));
          writeFileSync(
            join(process.env.E2E_DUMP, `${file}.json`),
            JSON.stringify(
              runs.map((r, i) => ({
                transport: transport[i],
                received: r.collector.received,
                page: r.pageServer.hits,
                backend: r.backend.hits,
                thirdParty: r.thirdParty.hits,
                console: r.console,
              })),
              null,
              1,
            ),
          );
        }
        await Promise.all(runs.map((r) => r.close()));
        expect(violations, "contract violations in what the collector received, or requests leaving this machine").toEqual([]);
      });
      body(b);
    });
  }
}

export async function start(b: BrowserHandle, opts: StartOptions = {}): Promise<Run> {
  const [backend, thirdParty] = await Promise.all([
    startServer({ traceHeaders: true }),
    startServer({ host: "localhost", traceHeaders: false }),
  ]);
  const vars: Record<string, string> = { api: backend.origin, third: thirdParty.origin, canary: CANARY };
  const pageServer = await startServer({ traceHeaders: true, pages: { manifest, vars, upstreams: inject("upstreams") } });
  const origin = pageServer.origin;
  const collector = await startCollector({ publicKey: PUBLIC_KEY, allowedOrigins: [origin], canaries: [CANARY] });
  const options = {
    release: "e2e-1",
    environment: "e2e",
    ...(opts.defaultTargets ? {} : { tracePropagationTargets: [`${origin}/`, `${backend.origin}/`] }),
    ...opts.options,
  };
  const config = { publicKey: PUBLIC_KEY, endpoint: collector.url, api: backend.origin, third: thirdParty.origin, canary: CANARY, options, addons: opts.addons };
  const context = await b.browser!.newContext({ viewport: { width: 1280, height: 800 } });
  const leaks: string[] = [];
  let seen = 0;
  context.on("request", (request) => {
    seen++;
    if (!onThisMachine(request.url())) leaks.push(`${request.method()} ${request.url()}`);
  });
  await context.addInitScript({
    content: `
window.__E2E__ = ${JSON.stringify(config)};
${initScript(collector.ingest, opts.session)}
${opts.script || ""}`,
  });
  const page = await context.newPage();
  const lines: string[] = [];
  page.on("console", (m) => lines.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => lines.push(`pageerror: ${e.message}`));
  let probed = false;
  const run: Run = {
    b,
    context,
    page,
    origin,
    api: backend.origin,
    third: thirdParty.origin,
    collector,
    pageServer,
    backend,
    thirdParty,
    console: lines,
    leaks,
    get seen() {
      return seen;
    },
    takeRefused: () =>
      page.evaluate(`(() => {
        const list = JSON.parse(sessionStorage.getItem(${JSON.stringify(REFUSED_KEY)}) || "[]");
        sessionStorage.removeItem(${JSON.stringify(REFUSED_KEY)});
        return list;
      })()`),
    async open(path = "/") {
      await page.goto(origin + path, { waitUntil: "load" });
      await page.waitForFunction("window.__e2eReady === true && window.__e2eSettled === true");
      if (!probed) {
        probed = true;
        const caps = await page.evaluate<Caps>(PROBE);
        expect(caps, `${b.name} no longer exposes what CAPS in harness/browsers.ts says: update the table`).toEqual(b.caps);
      }
    },
    async reload() {
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction("window.__e2eReady === true && window.__e2eSettled === true");
    },
    async leave() {
      await page.goto(origin + "/blank", { waitUntil: "load" });
    },
    flush: () => page.evaluate(`globalThis[Symbol.for("nestjs.observe.browser")].flush()`),
    transport: () => page.evaluate(`JSON.parse(sessionStorage.getItem(${JSON.stringify(TRANSPORT_KEY)}) || "[]")`),
    session: () => page.evaluate(`JSON.parse(sessionStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "null")`),
    traceId: () => page.evaluate(`globalThis[Symbol.for("nestjs.observe.browser")].currentTraceId()`),
    eval: (fn) => page.evaluate(fn),
    requests: (list) => page.evaluate(`e2e.requests(${JSON.stringify(list)})`),
    marked: async (name) => {
      await page.waitForFunction(`e2e.marks[${JSON.stringify(name)}] !== undefined`, undefined, { timeout: 15_000 });
    },
    async tap(id) {
      const count = `(e2e.counts[${JSON.stringify(id)}] || 0)`;
      const before = await page.evaluate<number>(count);
      await page.click(`#${id}`);
      await page.waitForFunction(`${count} > ${before}`, undefined, { timeout: 15_000 });
    },
    async close() {
      await context.close().catch(() => {});
      await Promise.all([collector.close(), pageServer.close(), backend.close(), thirdParty.close()]);
    },
  };
  b.runs.push(run);
  return run;
}

/** Where the page's guard lists what it refused, in sessionStorage. */
const REFUSED_KEY = "__e2e.refused";

/**
 * Before the app's scripts: a guard refusing sendBeacon, fetch and XHR to
 * any host but this machine's (the SDK takes `fetch` at init, so its own
 * transport goes through it), a log of every call the SDK makes to the
 * ingest endpoint, kept in sessionStorage so it outlives the page that made
 * it (the pagehide beacon), and the seeded session, once.
 */
function initScript(ingest: string, seed?: StartOptions["session"]): string {
  return `(() => {
  const KEY = ${JSON.stringify(TRANSPORT_KEY)};
  const ingest = ${JSON.stringify(ingest)};
  const REFUSED = ${JSON.stringify(REFUSED_KEY)};
  const report = console.error.bind(console);
  const local = (url) => {
    try {
      const u = new URL(url, location.href);
      if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return true;
      return /^(https?|wss?):$/.test(u.protocol) && /^(127\\.0\\.0\\.1|localhost|\\[::1\\])$/.test(u.hostname);
    } catch (e) {
      return false;
    }
  };
  const refuse = (via, url) => {
    try {
      const list = JSON.parse(sessionStorage.getItem(REFUSED) || "[]");
      list.push(via + " " + url);
      sessionStorage.setItem(REFUSED, JSON.stringify(list));
    } catch (e) {}
    report("[e2e] refused a request leaving this machine: " + via + " " + url);
    return new TypeError("e2e: refused a request leaving this machine");
  };
  const read = () => JSON.parse(sessionStorage.getItem(KEY) || "[]");
  const log = (entry) => {
    try {
      const list = read();
      list.push(entry);
      sessionStorage.setItem(KEY, JSON.stringify(list));
      return list.length - 1;
    } catch (e) {
      return -1;
    }
  };
  const update = (i, patch) => {
    try {
      const list = read();
      Object.assign(list[i], patch);
      sessionStorage.setItem(KEY, JSON.stringify(list));
    } catch (e) {}
  };
  const bytes = (body) => (typeof body == "string" ? new TextEncoder().encode(body).length : (body && (body.size || body.byteLength)) || 0);
  const beacon = navigator.sendBeacon;
  if (beacon) {
    navigator.sendBeacon = function (url, data) {
      if (!local(String(url))) {
        refuse("beacon", String(url));
        return false;
      }
      const ok = beacon.apply(this, arguments);
      if (String(url).startsWith(ingest)) log({ via: "beacon", ok, bytes: bytes(data), at: Date.now(), page: location.pathname });
      return ok;
    };
  }
  const fetch = window.fetch;
  window.fetch = function (input, init) {
    const url = input instanceof Request ? input.url : String(input);
    if (!local(url)) return Promise.reject(refuse("fetch", url));
    const promise = fetch.apply(this, arguments);
    if (url.startsWith(ingest)) {
      const i = log({ via: "fetch", bytes: bytes(init && init.body), at: Date.now(), page: location.pathname, keepalive: !!(init && init.keepalive), credentials: init && init.credentials });
      promise.then((res) => update(i, { status: res.status }), (err) => update(i, { error: String(err) }));
    }
    return promise;
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (!local(String(url))) throw refuse("xhr", String(url));
    return open.apply(this, arguments);
  };
  ${
    seed
      ? `try {
    if (!sessionStorage.getItem("__e2e.seeded")) {
      sessionStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify({ id: "s_e2eSeeded000001", ...seed }))});
      sessionStorage.setItem("__e2e.seeded", "1");
    }
  } catch (e) {}`
      : ""
  }
})();`;
}

/** Polls `fn` until it returns something truthy, or fails after `timeout` ms. */
type Falsy = undefined | null | false | 0 | "";
export async function until<T>(what: string, fn: () => T | Falsy | Promise<T | Falsy>, timeout = 15_000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeout} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** The 48-bit millisecond timestamp a UUIDv7 starts with. */
export const mintedAt = (id: string) => parseInt(id.replace(/-/g, "").slice(0, 12), 16);
