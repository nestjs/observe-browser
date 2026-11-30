// What the browser SDK costs a page, and whether it holds on to memory,
// measured in installed Google Chrome. Every number is taken against a
// control: the same page doing the same work without the SDK.
//
//   npm run perf                               all of it (~15 minutes)
//   PERF_ONLY=soak,storms npm run perf         some of it
//   PERF_VIEWS=2000 PERF_ROUNDS=9 npm run perf
//   PERF_ONLY=soak PERF_STATES=accepted PERF_VIEWS=8000 PERF_WARM=2000
//                                              one state, longer (and the control)
//   PERF_ONLY=diff PERF_DIFF_STATE=refused     what one state's soak keeps,
//                                              object group by group, with paths
//   PERF_OUT=<dir>                             somewhere other than .tmp/perf
//
// - load:    the SDK script's main-thread time while the page loads (its
//            EvaluateScript, init() included) and init() alone, at 1x and 4x
//            CPU throttling, and a profile of where it goes;
// - ops:     its cost per fetch, XHR, console call, route change, click and
//            captured error, with the network and the console stubbed out,
//            so only the SDK's own work differs;
// - flush:   the hide-time flush for a typical page and for the most a page
//            can hold, and observe.flush() of that;
// - session: an SPA session's extra main-thread time per view, at 4x;
// - bfcache: whether Back still restores the page from the back/forward
//            cache, with a beacon in flight, and for a page served no-store;
// - soak:    thousands of views in each state the transport can be in
//            (accepted, down, paused, refused, consent pending, not
//            sampled), each measurement right after a flush;
// - storms:  one view taking 20,000 errors, fetches, console lines or
//            clicks, or 3,000 polls, after a warm-up: what stays;
// - adapters: the framework adapters over an application's life. A React
//            root (StrictMode, a data router) and a Vue app (router and
//            plugin) made and thrown away hundreds of times: what a cycle
//            keeps in heap, listeners and live routers, over the same page
//            with the SDK never started. And an Angular application on
//            zone.js: whether it becomes stable, and how many times the
//            zone turns while idle, on key presses and on a click, over the
//            same application with the SDK switched off.
//            PERF_CYCLES=300 by default.
//
// A leak is a slope, not a number: the soak compares the live JavaScript
// objects of heap snapshots past every cap (at WARM and at the end) with
// the control's, and tracks DOM nodes, listeners and detached nodes. The
// heap counter's own slope is reported beside it; it also counts code V8
// compiles as functions get hot. THRESHOLDS below fail the run (exit 1).
// The report goes to .tmp/perf/report.{json,md}. Timings are only as good
// as the machine is quiet: run nothing alongside.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSite, SITE } from "./build.mjs";
import { launchChrome, sleep } from "./cdp.mjs";
import { diff, snapshot } from "./heap.mjs";
import { deadEndpoint, startCollector, startSite } from "./servers.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.PERF_OUT || join(here, "../../.tmp/perf");
const ONLY = (process.env.PERF_ONLY || "load,ops,flush,session,bfcache,soak,storms,adapters").split(",").map((s) => s.trim());
/** Mount-and-unmount cycles of the adapters section, after a warm-up of 50. */
const CYCLES = Number(process.env.PERF_CYCLES || 300);
const VIEWS = Number(process.env.PERF_VIEWS || 2000);
const ROUNDS = Number(process.env.PERF_ROUNDS || 9);
const EVERY = Math.max(50, Math.round(VIEWS / 8));
/** Views before the soak's slope is fitted: past every cap (100 unsent views, 30 breadcrumbs, 100 errors a page). */
const WARM = Number(process.env.PERF_WARM) || Math.min(500, Math.round(VIEWS / 4));
/** PERF_STATES=accepted,…: soak only these (and the control). */
const STATE_FILTER = (process.env.PERF_STATES || "").split(",").map((s) => s.trim()).filter(Boolean);

export const THRESHOLDS = {
  /**
   * Live JavaScript objects (heap snapshots) added per view past WARM, over
   * the control's (bytes). The heap counter's own slope is reported beside
   * it, but it also counts code V8 compiles and re-optimises as functions
   * get hot, which is not a leak.
   */
  jsGrowth: 16,
  /** DOM nodes kept per view, over the control's. */
  nodeSlope: 0.5,
  /** Event listeners added per view, over the control's. */
  listenerSlope: 0.01,
  /** What one storm of 20,000 may leave behind after GC, over the control's (bytes). */
  storm: 256 * 1024,
  /** The hide-time flush at its worst, at 4x CPU throttling (ms): one long task's worth. */
  hide4x: 50,
  /**
   * What one mount-and-unmount cycle of a framework's application may keep,
   * over the same page with the SDK never started: heap (bytes; the heap
   * counter, so it carries some of V8's own bookkeeping), event listeners,
   * and routers or apps still reachable at the end.
   */
  adapterHeap: 1024,
  adapterListeners: 0.01,
  adapterAlive: 2,
  /** Turns of Angular's zone the SDK may add: while idle, on 20 key presses, on a click. */
  zoneTurns: 0,
};

const PUBLIC_KEY = "pk_" + "perfHarness".padEnd(32, "0");
const failures = [];
const report = { at: new Date().toISOString(), views: VIEWS, rounds: ROUNDS, thresholds: THRESHOLDS };

// --- statistics --------------------------------------------------------------

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const spread = (xs) => [Math.min(...xs), Math.max(...xs)];
/** Least-squares slope of y over x. */
function slope(points, x, y) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[x], 0) / n;
  const my = points.reduce((s, p) => s + p[y], 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p[x] - mx) * (p[y] - my);
    den += (p[x] - mx) ** 2;
  }
  return den ? num / den : 0;
}
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const kb = (bytes) => `${r1(bytes / 1024)} KB`;

// --- the page ------------------------------------------------------------------

const STUB_FETCH = `(() => {
  let ingest = 0, bytes = 0;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || String(input);
    if (url.includes("/browser/v1/")) { ingest++; bytes += init && init.body ? init.body.length : 0; }
    return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } }));
  };
  window.__stub = () => ({ ingest, bytes });
})();`;
const STUB_CONSOLE = `for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = function () {};`;

let scriptId;
/** What the next page load runs before its own scripts: the SDK's options and any stubs. */
async function prepare(cdp, { options, stubFetch, stubConsole, rows }) {
  if (scriptId) await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptId });
  const source = [
    `window.__PERF__ = ${JSON.stringify({ options, rows })};`,
    stubFetch ? STUB_FETCH : "",
    stubConsole ? STUB_CONSOLE : "",
  ].join("\n");
  ({ identifier: scriptId } = await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source }));
}

async function browser() {
  const chrome = await launchChrome();
  scriptId = undefined;
  await chrome.cdp.send("Page.enable");
  await chrome.cdp.send("HeapProfiler.enable");
  await chrome.cdp.send("Performance.enable");
  return chrome;
}

const throttle = (cdp, rate) => cdp.send("Emulation.setCPUThrottlingRate", { rate });

/** Self time per function of the unminified SDK in a CPU profile, and the SDK's share. */
function attribute(profile, per = 1) {
  const source = readFileSync(join(SITE, "sdk.dev.js"), "utf8").split("\n");
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  for (let k = 0; k < profile.samples.length; k++) {
    const id = profile.samples[k];
    self.set(id, (self.get(id) || 0) + (profile.timeDeltas[k] || 0));
  }
  const fns = new Map();
  let sdkUs = 0;
  let totalUs = 0;
  for (const [id, us] of self) {
    const { functionName, url, lineNumber } = byId.get(id).callFrame;
    totalUs += us;
    if (!url.endsWith("/sdk.dev.js")) continue;
    sdkUs += us;
    const name = functionName || `(anonymous) ${source[lineNumber]?.trim().slice(0, 70)}`;
    fns.set(name, (fns.get(name) || 0) + us);
  }
  return {
    sdkSelfMs: r2(sdkUs / 1000 / per),
    shareOfSampled: `${r1((sdkUs / totalUs) * 100)}%`,
    top: [...fns.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, us]) => [name, r2(us / 1000 / per)]),
  };
}

async function profiled(cdp, fn) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 50 });
  await cdp.send("Profiler.start");
  await fn();
  const { profile } = await cdp.send("Profiler.stop");
  await cdp.send("Profiler.disable");
  return profile;
}

// --- the guard's self-test -----------------------------------------------------------

async function guard(cdp, site) {
  await prepare(cdp, {});
  await cdp.goto(`${site}/?sdk=0`);
  const outcome = await cdp.eval(`Promise.all([
    "https://observe-api.nestjs.com/browser/v1/${PUBLIC_KEY}",
    "http://1.1.1.1/",
    "http://example.com/",
    location.origin + "/api/guard",
  ].map((u) => fetch(u, { method: "POST", body: "{}" }).then(() => "reached", () => "refused")))`);
  report.guard = outcome;
  if (outcome.join() !== "refused,refused,refused,reached") {
    throw new Error(`the loopback guard let a request out, or blocked this machine: ${outcome.join(", ")}`);
  }
}

// --- load ------------------------------------------------------------------------------

async function load(cdp, site, collector) {
  const result = {};
  for (const rate of [1, 4]) {
    await throttle(cdp, rate);
    const runs = { sdk: [], control: [] };
    for (let i = 0; i < ROUNDS; i++) {
      for (const variant of i % 2 ? ["sdk", "control"] : ["control", "sdk"]) {
        await prepare(cdp, { options: variant === "sdk" ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined });
        const events = await cdp.trace(async () => {
          await cdp.goto(`${site}/?sdk=${variant === "sdk" ? 1 : 0}`);
          await sleep(200);
        });
        const evalMs = (suffix) =>
          events
            .filter((e) => e.name === "EvaluateScript" && e.args?.data?.url?.endsWith(suffix))
            .reduce((s, e) => s + (e.dur || 0), 0) / 1000;
        const page = await cdp.eval(`({
          initMs: window.__initMs || 0,
          fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime || 0,
          load: performance.getEntriesByType("navigation")[0]?.loadEventEnd || 0,
        })`);
        runs[variant].push({ sdkScript: evalMs("/sdk.js"), app: evalMs("/app.js"), ...page });
      }
    }
    const pick = (variant, key) => runs[variant].map((r) => r[key]);
    result[`${rate}x`] = {
      sdkScriptMs: r2(median(pick("sdk", "sdkScript"))),
      sdkScriptSpread: spread(pick("sdk", "sdkScript")).map(r2),
      initMs: r2(median(pick("sdk", "initMs"))),
      initSpread: spread(pick("sdk", "initMs")).map(r2),
      fcpMs: { sdk: r1(median(pick("sdk", "fcp"))), control: r1(median(pick("control", "fcp"))) },
      loadMs: { sdk: r1(median(pick("sdk", "load"))), control: r1(median(pick("control", "load"))) },
    };
  }
  // Where it goes: loads of the unminified build, profiled from navigation.
  await throttle(cdp, 4);
  await prepare(cdp, { options: { publicKey: PUBLIC_KEY, endpoint: collector.url } });
  const loads = 5;
  const profile = await profiled(cdp, async () => {
    for (let i = 0; i < loads; i++) {
      await cdp.goto(`${site}/?sdk=dev`);
      await sleep(200);
    }
  });
  result.profile4x = attribute(profile, loads);
  await throttle(cdp, 1);
  report.load = result;
}

// --- ops -------------------------------------------------------------------------------

const OPS = [
  ["click", "click breadcrumb", 2000, "perf.bench.click(2000)"],
  ["console", "console.warn(text, {…}, […])", 2000, "perf.bench.console(2000)"],
  ["nav", "pushState route change", 500, "perf.bench.nav(500)"],
  ["fetch", "fetch (a span, traceparent)", 500, "perf.bench.fetch(500)"],
  ["xhr", "XHR open/send/abort", 500, "perf.bench.xhr(500)"],
  ["capture", "captureError, under the cap", 100, "perf.bench.capture(100, 0)"],
  ["pastCap", "captureError, past the cap", 1000, "perf.bench.capture(1000, 100)"],
];

async function ops(cdp, site, collector) {
  const result = {};
  for (const rate of [1, 4]) {
    await throttle(cdp, rate);
    const per = Object.fromEntries(OPS.map(([key]) => [key, { sdk: [], control: [] }]));
    for (let i = 0; i < ROUNDS; i++) {
      for (const variant of i % 2 ? ["sdk", "control"] : ["control", "sdk"]) {
        await prepare(cdp, {
          options: variant === "sdk" ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined,
          stubFetch: true,
          stubConsole: true,
        });
        await cdp.goto(`${site}/?sdk=${variant === "sdk" ? 1 : 0}`);
        await sleep(200);
        for (const [key, , n, expression] of OPS) per[key][variant].push((await cdp.eval(expression)) / n);
      }
    }
    result[`${rate}x`] = Object.fromEntries(
      OPS.map(([key, label, n]) => {
        const sdk = per[key].sdk;
        const control = per[key].control;
        const diffs = sdk.map((v, j) => (v - control[j]) * 1000);
        return [key, { label, n, sdkUs: r2(median(sdk) * 1000), controlUs: r2(median(control) * 1000), addedUs: r2(median(diffs)), addedSpread: spread(diffs).map(r2) }];
      }),
    );
  }
  await throttle(cdp, 1);
  report.ops = result;
}

// --- flush -------------------------------------------------------------------------------

async function flushes(cdp, site, collector) {
  const result = {};
  for (const rate of [1, 4]) {
    await throttle(cdp, rate);
    const flush = [];
    const hide = [];
    for (let i = 0; i < Math.ceil(ROUNDS / 2); i++) {
      await prepare(cdp, { options: { publicKey: PUBLIC_KEY, endpoint: collector.url }, stubFetch: true, stubConsole: true });
      await cdp.goto(`${site}/?sdk=1`);
      await cdp.eval("perf.bench.worstCase()");
      const before = await cdp.eval("__stub()");
      const f = await cdp.eval("perf.bench.flush()");
      const after = await cdp.eval("__stub()");
      flush.push({ ...f, beacons: after.ingest - before.ingest, bytes: after.bytes - before.bytes, early: before.ingest });

      await cdp.goto(`${site}/?sdk=1`);
      await cdp.eval("perf.bench.worstCase()");
      const sent = collector.stats.beacons;
      const ms = await cdp.eval("perf.bench.hide()");
      await sleep(300);
      hide.push({ ms, beacons: collector.stats.beacons - sent });
    }
    // And as most pages leave: a few views, one error, the open view.
    const typical = [];
    for (let i = 0; i < ROUNDS; i++) {
      await prepare(cdp, { options: { publicKey: PUBLIC_KEY, endpoint: collector.url } });
      await cdp.goto(`${site}/?sdk=1`);
      await sleep(200);
      await steps(cdp, 3);
      await cdp.eval("observe.captureError(new Error('one'))");
      typical.push(await cdp.eval("perf.bench.hide()"));
    }
    result[`${rate}x`] = {
      typicalHideMs: r2(median(typical)),
      typicalHideSpread: spread(typical).map(r2),
      flushSyncMs: r2(median(flush.map((f) => f.sync))),
      flushTotalMs: r2(median(flush.map((f) => f.total))),
      flushBeacons: median(flush.map((f) => f.beacons)),
      flushKB: r1(median(flush.map((f) => f.bytes)) / 1024),
      timerFlushedEarly: flush.some((f) => f.early > 0),
      hideMs: r2(median(hide.map((h) => h.ms))),
      hideSpread: spread(hide.map((h) => h.ms)).map(r2),
      hideBeaconsDelivered: median(hide.map((h) => h.beacons)),
    };
  }
  await throttle(cdp, 1);
  report.flush = result;
  if (result["4x"].hideMs > THRESHOLDS.hide4x) {
    failures.push(`hide-time flush at its worst took ${result["4x"].hideMs} ms at 4x (limit ${THRESHOLDS.hide4x})`);
  }
}

// --- session -------------------------------------------------------------------------------

async function steps(cdp, n) {
  const next = await cdp.eval("perf.centre('next')");
  const act = await cdp.eval("perf.centre('act')");
  for (let i = 0; i < n; i++) {
    await cdp.click(act);
    await cdp.click(next);
    await cdp.eval("perf.settled()");
  }
}

async function session(cdp, site, collector) {
  const PER = 30;
  await throttle(cdp, 4);
  const runs = { sdk: [], control: [] };
  for (let i = 0; i < ROUNDS; i++) {
    for (const variant of i % 2 ? ["sdk", "control"] : ["control", "sdk"]) {
      await prepare(cdp, { options: variant === "sdk" ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined });
      await cdp.goto(`${site}/?sdk=${variant === "sdk" ? 1 : 0}`);
      await sleep(300);
      const m0 = await cdp.metrics();
      await steps(cdp, PER);
      const m1 = await cdp.metrics();
      runs[variant].push({ task: ((m1.task - m0.task) * 1000) / PER, script: ((m1.script - m0.script) * 1000) / PER });
    }
  }
  const diffs = (key) => runs.sdk.map((r, j) => r[key] - runs.control[j][key]);

  // Where the SDK's time goes: one profiled session on the unminified build.
  await prepare(cdp, { options: { publicKey: PUBLIC_KEY, endpoint: collector.url } });
  await cdp.goto(`${site}/?sdk=dev`);
  await sleep(300);
  const profile = await profiled(cdp, () => steps(cdp, PER));
  await throttle(cdp, 1);
  report.session = {
    views: PER,
    cpu: "4x",
    taskMsPerView: { sdk: r2(median(runs.sdk.map((r) => r.task))), control: r2(median(runs.control.map((r) => r.task))) },
    addedTaskMsPerView: r2(median(diffs("task"))),
    addedTaskSpread: spread(diffs("task")).map(r2),
    addedScriptMsPerView: r2(median(diffs("script"))),
    profiled: attribute(profile, PER),
  };
}

// --- bfcache ------------------------------------------------------------------------------

// A page served no-store (most signed-in apps) is kept by Chrome's
// back/forward cache unless a script of it read a no-store response: the
// last row is what the API's beacon replies did until 2026-11-28, shown, not
// held to the control.
const BFCACHE = [
  ["control", {}],
  ["sdk", { sdk: true }],
  ["sdk, a beacon in flight", { sdk: true, inFlight: true }],
  ["control, no-store page", { ccns: true }],
  ["sdk, no-store page", { sdk: true, ccns: true }],
  ["sdk, no-store page, replies no-store (what a no-cache reply avoids)", { sdk: true, ccns: true, repliesNoStore: true, shown: true }],
];

async function bfcache(cdp, site, collector) {
  const result = {};
  for (const [variant, v] of BFCACHE) {
    await prepare(cdp, { options: v.sdk ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined });
    collector.setNoStore(!!v.repliesNoStore);
    await cdp.goto(`${site}/?sdk=${v.sdk ? 1 : 0}${v.ccns ? "&ccns=1" : ""}`);
    await sleep(300);
    await steps(cdp, 3);
    // The SDK has read a reply (the closed views went), or has a beacon out.
    if (v.sdk && !v.inFlight) await cdp.eval("observe.flush()");
    if (v.inFlight) {
      collector.setMode("slow");
      await cdp.eval("void observe.flush()");
      await sleep(100);
    }
    const reasons = [];
    const off = cdp.on("Page.backForwardCacheNotUsed", (p) => reasons.push(...(p.notRestoredExplanations || []).map((e) => e.reason)));
    await cdp.goto(`${site}/blank`);
    const { currentIndex, entries } = await cdp.send("Page.getNavigationHistory");
    const back = cdp.waitFor("Page.frameNavigated", (p) => !p.frame.parentId, 15_000);
    await cdp.send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    const nav = await back;
    await sleep(500);
    off();
    collector.setMode("ok");
    collector.setNoStore(false);
    const restored = (await cdp.eval("window.perf ? perf.restored() : 0")) > 0;
    result[variant] = { restored, type: nav.type, reasons: [...new Set(reasons)], ...(v.shown ? { shown: true } : {}) };
  }
  report.bfcache = result;
  for (const [variant, r] of Object.entries(result)) {
    if (r.shown) continue;
    const control = variant.includes("no-store page") ? result["control, no-store page"] : result.control;
    if (control.restored && !r.restored) failures.push(`bfcache: ${variant} not restored (${r.reasons.join(", ") || "no reason given"})`);
  }
}

// --- soak ----------------------------------------------------------------------------------

const STATES = {
  accepted: { mode: "ok" },
  down: { endpoint: "dead" },
  paused: { mode: "paused" },
  refused: { mode: "refused" },
  "consent pending": { mode: "ok", options: { consent: "pending" } },
  "not sampled": { mode: "ok", options: { sampleRate: 0 } },
  control: { mode: "ok", control: true },
};

async function soak(site, collector) {
  const dead = await deadEndpoint();
  const result = {};
  for (const [name, state] of Object.entries(STATES)) {
    if (STATE_FILTER.length && name !== "control" && !STATE_FILTER.includes(name)) continue;
    const { cdp, close } = await browser();
    try {
      collector.setMode(state.mode || "ok");
      collector.reset();
      await prepare(cdp, {
        options: state.control ? undefined : { publicKey: PUBLIC_KEY, endpoint: state.endpoint === "dead" ? dead : collector.url, ...state.options },
      });
      await cdp.goto(`${site}/?sdk=${state.control ? 0 : 1}`);
      await sleep(500);
      const next = await cdp.eval("perf.centre('next')");
      const act = await cdp.eval("perf.centre('act')");
      // Each measurement right after a flush: where it can send, the SDK
      // then holds the same (the open view, the last 10 sent), whatever the
      // 5 s timer's phase - a full buffer at one checkpoint and an empty
      // one at the next would read as growth. Where it cannot, no change.
      const settledHeap = async () => {
        await cdp.eval("window.observe ? observe.flush() : 0");
        return cdp.heap();
      };
      const settledSnapshot = async () => {
        await cdp.eval("window.observe ? observe.flush() : 0");
        return snapshot(cdp);
      };
      const points = [{ views: 0, ...(await settledHeap()) }];
      const t0 = Date.now();
      let first;
      let from = 0;
      for (let i = 1; i <= VIEWS; i++) {
        await cdp.click(act);
        await cdp.click(next);
        await cdp.eval("perf.settled()");
        if (i % EVERY === 0) points.push({ views: i, ...(await settledHeap()) });
        // Past every cap: what the live JavaScript objects are from here on.
        if (!first && i >= WARM && i % EVERY === 0) {
          first = await settledSnapshot();
          from = i;
        }
      }
      const js = diff(first, await settledSnapshot());
      const fit = points.filter((p) => p.views >= WARM);
      result[name] = {
        seconds: Math.round((Date.now() - t0) / 1000),
        jsGrowthPerView: r1(js.jsBytes.grew / (VIEWS - from)),
        codeGrowthPerView: r1((js.types.code || 0) / (VIEWS - from)),
        js,
        heapSlope: r1(slope(fit, "views", "heap")),
        nodeSlope: r2(slope(fit, "views", "nodes")),
        listenerSlope: r2(slope(fit, "views", "listeners")),
        heapAtWarm: fit[0].heap,
        heapAtEnd: points.at(-1).heap,
        nodesAtEnd: points.at(-1).nodes,
        listenersAtEnd: points.at(-1).listeners,
        beacons: collector.stats.beacons,
        statuses: { ...collector.stats.statuses },
        points,
      };
      console.error(`perf: soak ${name}: ${result[name].heapSlope} B/view, ${kb(result[name].heapAtEnd)} at ${VIEWS} views, ${result[name].beacons} beacons`);
    } finally {
      await close();
    }
  }
  collector.setMode("ok");
  report.soak = result;
  const c = result.control;
  for (const [name, r] of Object.entries(result)) {
    if (name === "control") continue;
    r.overControl = {
      jsGrowthPerView: r1(r.jsGrowthPerView - c.jsGrowthPerView),
      heapSlope: r1(r.heapSlope - c.heapSlope),
      nodeSlope: r2(r.nodeSlope - c.nodeSlope),
      listenerSlope: r2(r.listenerSlope - c.listenerSlope),
      heapAtEnd: r.heapAtEnd - c.heapAtEnd,
    };
    if (r.overControl.jsGrowthPerView > THRESHOLDS.jsGrowth) failures.push(`soak ${name}: live JavaScript objects grow ${r.overControl.jsGrowthPerView} B/view over the control's (limit ${THRESHOLDS.jsGrowth})`);
    if (r.overControl.nodeSlope > THRESHOLDS.nodeSlope) failures.push(`soak ${name}: ${r.overControl.nodeSlope} DOM nodes kept per view over the control's`);
    if (r.overControl.listenerSlope > THRESHOLDS.listenerSlope) failures.push(`soak ${name}: ${r.overControl.listenerSlope} listeners added per view over the control's`);
  }
}

// --- storms --------------------------------------------------------------------------------

// Each storm runs a warm-up first: what the first calls compile and set up
// once is not what a storm leaves behind.
const STORMS = [
  ["errors", "captureError, each its own message", "perf.bench.capture(2100, 0)", "perf.bench.capture(20000, 2100)", 20000],
  ["fetches", "fetch on one view, 100 at a time", "perf.bench.fetchOneView(2000)", "perf.bench.fetchOneView(20000)", 20000],
  ["polls", "fetch on one view, one at a time (a view that polls)", "perf.bench.poll(300)", "perf.bench.poll(3000)", 3000],
  ["console", "console.warn with an object", "perf.bench.console(2000)", "perf.bench.console(20000)", 20000],
  ["clicks", "clicks on one element", "perf.bench.click(2000)", "perf.bench.click(20000)", 20000],
];

async function storms(cdp, site, collector) {
  const result = {};
  for (const [key, label, warm, storm, n] of STORMS) {
    const row = { label };
    for (const variant of ["control", "sdk"]) {
      await prepare(cdp, {
        options: variant === "sdk" ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined,
        stubFetch: true,
        stubConsole: true,
      });
      await cdp.goto(`${site}/?sdk=${variant === "sdk" ? 1 : 0}`);
      await sleep(200);
      await cdp.eval(warm);
      const before = await cdp.heap();
      const out = await cdp.eval(storm);
      const after = await cdp.heap();
      // A number is the storm's time; the poll storm tells its first and last tenth apart.
      row[variant] = {
        kept: after.heap - before.heap,
        nodes: after.nodes - before.nodes,
        usPerOp: r2(typeof out === "number" ? (out / n) * 1000 : out.lastUs),
        ...(typeof out === "object" ? { firstUs: r2(out.firstUs), lastUs: r2(out.lastUs) } : {}),
      };
    }
    row.keptOverControl = row.sdk.kept - row.control.kept;
    row.addedUsPerOp = r2(row.sdk.usPerOp - row.control.usPerOp);
    result[key] = row;
    if (row.keptOverControl > THRESHOLDS.storm) failures.push(`storm ${key}: ${kb(row.keptOverControl)} kept after GC (limit ${kb(THRESHOLDS.storm)})`);
  }
  report.storms = result;
}

// --- diff: what one state's soak keeps, object by object ------------------------------------

async function heapDiff(site, collector) {
  const name = process.env.PERF_DIFF_STATE || "not sampled";
  const state = STATES[name];
  if (!state) throw new Error(`PERF_DIFF_STATE: no state ${name} (${Object.keys(STATES).join(", ")})`);
  const dead = await deadEndpoint();
  const { cdp, close } = await browser();
  try {
    collector.setMode(state.mode || "ok");
    await prepare(cdp, {
      options: state.control ? undefined : { publicKey: PUBLIC_KEY, endpoint: state.endpoint === "dead" ? dead : collector.url, ...state.options },
    });
    await cdp.goto(`${site}/?sdk=${state.control ? 0 : 1}`);
    await sleep(500);
    const half = Math.round(VIEWS / 2);
    await steps(cdp, half);
    const a = await snapshot(cdp);
    await steps(cdp, VIEWS - half);
    const b = await snapshot(cdp);
    report.diff = { state: name, from: half, to: VIEWS, ...diff(a, b) };
    console.error(JSON.stringify(report.diff, null, 2));
  } finally {
    collector.setMode("ok");
    await close();
  }
}

// --- adapters: an application's life, and Angular's zone -------------------------------------

/** Every variant has the adapter on the page; the control never starts the SDK. */
const ADAPTER_VARIANTS = ["control", "sdk"];

async function adapters(site, collector) {
  const result = { cycles: CYCLES, lifecycles: {}, zone: {} };
  const WARM_CYCLES = 50;
  // React and Vue: an application made and thrown away, again and again.
  for (const page of ["react", "vue"]) {
    const row = {};
    for (const variant of ADAPTER_VARIANTS) {
      const { cdp, close } = await browser();
      try {
        collector.setMode("ok");
        collector.reset();
        await prepare(cdp, { options: variant == "sdk" ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined });
        await cdp.goto(`${site}/adapters/${page}`);
        await cdp.eval(`adapter.cycles(${WARM_CYCLES})`, 300_000);
        await cdp.eval("adapter.flush()");
        const from = await cdp.heap();
        await cdp.eval(`adapter.cycles(${CYCLES})`, 600_000);
        // What the cycles' views are worth is sent, as it would be within 5 s: measured after, like the soak.
        await cdp.eval("adapter.flush()");
        const to = await cdp.heap();
        row[variant] = {
          heapPerCycle: Math.round((to.heap - from.heap) / CYCLES),
          listenersPerCycle: r2((to.listeners - from.listeners) / CYCLES),
          made: await cdp.eval("adapter.made()"),
          alive: await cdp.eval("adapter.alive()"),
          beacons: collector.stats.beacons,
        };
      } finally {
        await close();
      }
    }
    row.overControl = {
      heapPerCycle: row.sdk.heapPerCycle - row.control.heapPerCycle,
      listenersPerCycle: r2(row.sdk.listenersPerCycle - row.control.listenersPerCycle),
      alive: row.sdk.alive - row.control.alive,
    };
    result.lifecycles[page] = row;
    const o = row.overControl;
    if (o.heapPerCycle > THRESHOLDS.adapterHeap) failures.push(`adapters ${page}: ${o.heapPerCycle} B kept per cycle over the control's (limit ${THRESHOLDS.adapterHeap})`);
    if (o.listenersPerCycle > THRESHOLDS.adapterListeners) failures.push(`adapters ${page}: ${o.listenersPerCycle} listeners added per cycle over the control's`);
    if (o.alive > THRESHOLDS.adapterAlive) failures.push(`adapters ${page}: ${row.sdk.alive} of ${row.sdk.made} routers or apps still reachable, ${o.alive} more than the control's`);
    if (!row.sdk.beacons) failures.push(`adapters ${page}: the SDK sent nothing, so the page did not exercise it`);
  }
  // Angular on zone.js: stable or not, and what turns the zone.
  for (const variant of ADAPTER_VARIANTS) {
    const { cdp, close } = await browser();
    try {
      collector.setMode("ok");
      collector.reset();
      await prepare(cdp, { options: variant == "sdk" ? { publicKey: PUBLIC_KEY, endpoint: collector.url } : undefined });
      await cdp.goto(`${site}/adapters/angular`);
      for (let i = 0; i < 100 && !(await cdp.eval("adapter.ready")); i++) await sleep(50);
      await sleep(1500);
      const turns = () => cdp.eval("adapter.turns()");
      const stableAt = await cdp.eval("adapter.stableAt()");
      // Past a flush of the SDK's 5 s timer.
      let before = await turns();
      await sleep(6000);
      const idle = (await turns()) - before;
      // Twenty keys into a field Angular listens to nothing on, then a click on the page's margin.
      await cdp.eval(`document.getElementById("field").focus()`);
      before = await turns();
      for (let i = 0; i < 20; i++) {
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a" });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" });
      }
      await sleep(200);
      const keys = (await turns()) - before;
      before = await turns();
      await cdp.click([3, 3]);
      await sleep(200);
      const click = (await turns()) - before;
      // A navigation, which does turn the zone: how many times, with the SDK's settle timers.
      before = await turns();
      await cdp.eval("adapter.navigate(1)");
      await sleep(2500);
      const navigation = (await turns()) - before;
      result.zone[variant] = { stableAt, unstableAgain: await cdp.eval("adapter.unstableAgain()"), idle, keys, click, navigation, beacons: collector.stats.beacons };
    } finally {
      await close();
    }
  }
  const { control, sdk } = result.zone;
  if (control.stableAt === undefined) failures.push("adapters angular: the control application never became stable, so the page proves nothing");
  if (sdk.stableAt === undefined) failures.push("adapters angular: on zone.js the application never becomes stable with the SDK");
  for (const what of ["idle", "keys", "click", "navigation"]) {
    const over = sdk[what] - control[what];
    if (over > THRESHOLDS.zoneTurns) failures.push(`adapters angular: ${over} more turn(s) of the zone with the SDK (${what})`);
  }
  if (!sdk.beacons) failures.push("adapters angular: the SDK sent nothing, so the page did not exercise it");
  report.adapters = result;
}

// --- the report ----------------------------------------------------------------------------

function markdown() {
  const lines = [`# observe-browser perf, ${report.at}`, "", `Chrome ${report.chrome}; SDK ${report.build.version}: sdk.js ${report.build.sdkBytes} B min, ${report.build.sdkGzip} B min+gzip (core + web-vitals).`, ""];
  if (report.load) {
    lines.push("## Page load", "", "| CPU | SDK script (EvaluateScript, init included) | init() | FCP sdk / control | load sdk / control |", "|---|---|---|---|---|");
    for (const [rate, r] of Object.entries(report.load)) {
      if (rate === "profile4x") continue;
      lines.push(`| ${rate} | ${r.sdkScriptMs} ms (${r.sdkScriptSpread.join("-")}) | ${r.initMs} ms (${r.initSpread.join("-")}) | ${r.fcpMs.sdk} / ${r.fcpMs.control} ms | ${r.loadMs.sdk} / ${r.loadMs.control} ms |`);
    }
    const p = report.load.profile4x;
    lines.push("", `Profiled at 4x (unminified build): SDK self time ${p.sdkSelfMs} ms per load. Top: ${p.top.map(([n, ms]) => `${n} ${ms}`).join("; ")}.`, "");
  }
  if (report.ops) {
    lines.push("## Per operation (added by the SDK, median of rounds; range)", "", "| operation | 1x | 4x |", "|---|---|---|");
    for (const [key, op] of Object.entries(report.ops["1x"])) {
      const o4 = report.ops["4x"][key];
      lines.push(`| ${op.label} | ${op.addedUs} µs (${op.addedSpread.join(" to ")}) | ${o4.addedUs} µs (${o4.addedSpread.join(" to ")}) |`);
    }
    lines.push("");
  }
  if (report.flush) {
    lines.push("## Flushes", "", "| CPU | pagehide, typical (3 views, 1 error) | pagehide, the most a page holds (sync) | observe.flush() of that, sync / total | beacons, payload |", "|---|---|---|---|---|");
    for (const [rate, f] of Object.entries(report.flush)) {
      lines.push(`| ${rate} | ${f.typicalHideMs} ms (${f.typicalHideSpread.join("-")}) | ${f.hideMs} ms (${f.hideSpread.join("-")}), ${f.hideBeaconsDelivered} beacon(s) delivered | ${f.flushSyncMs} / ${f.flushTotalMs} ms | ${f.flushBeacons} beacons, ${f.flushKB} KB${f.timerFlushedEarly ? " (a timer flush ran first)" : ""} |`);
    }
    lines.push("");
  }
  if (report.session) {
    const s = report.session;
    lines.push(
      "## SPA session at 4x CPU",
      "",
      `Main-thread time per view: ${s.taskMsPerView.sdk} ms with the SDK, ${s.taskMsPerView.control} ms without: +${s.addedTaskMsPerView} ms (${s.addedTaskSpread.join(" to ")}); script +${s.addedScriptMsPerView} ms.`,
      `Profiled (unminified build): SDK self time ${s.profiled.sdkSelfMs} ms per view, ${s.profiled.shareOfSampled} of sampled time. Top: ${s.profiled.top.map(([n, ms]) => `${n} ${ms}`).join("; ")}.`,
      "",
    );
  }
  if (report.bfcache) {
    lines.push("## Back/forward cache", "", "| page | restored | not restored because |", "|---|---|---|");
    for (const [variant, r] of Object.entries(report.bfcache)) lines.push(`| ${variant} | ${r.restored ? "yes" : "no"} | ${r.reasons.join(", ") || "-"} |`);
    lines.push("");
  }
  if (report.soak) {
    lines.push(`## Soak: ${VIEWS} views, growth measured from view ${WARM}`, "", "| state | live JS objects per view (over control) | heap counter slope (over control) | heap at end (over control) | DOM nodes/view | listeners/view | beacons |", "|---|---|---|---|---|---|---|");
    for (const [name, r] of Object.entries(report.soak)) {
      const o = r.overControl;
      lines.push(`| ${name} | ${r.jsGrowthPerView} B${o ? ` (${o.jsGrowthPerView})` : ""} | ${r.heapSlope} B/view${o ? ` (${o.heapSlope})` : ""} | ${kb(r.heapAtEnd)}${o ? ` (${o.heapAtEnd >= 0 ? "+" : ""}${kb(o.heapAtEnd)})` : ""} | ${r.nodeSlope}${o ? ` (${o.nodeSlope})` : ""} | ${r.listenerSlope}${o ? ` (${o.listenerSlope})` : ""} | ${r.beacons} ${JSON.stringify(r.statuses)} |`);
    }
    lines.push("");
  }
  if (report.storms) {
    lines.push("## Storms on one view (after a warm-up)", "", "| storm | kept after GC, over control | added per call |", "|---|---|---|");
    for (const r of Object.values(report.storms)) {
      const drift = r.sdk.firstUs !== undefined ? ` (with the SDK: first tenth ${r.sdk.firstUs} µs, last tenth ${r.sdk.lastUs} µs; without: ${r.control.firstUs} / ${r.control.lastUs})` : "";
      lines.push(`| ${r.label} | ${kb(r.keptOverControl)} | ${r.addedUsPerOp} µs${drift} |`);
    }
    lines.push("");
  }
  if (report.adapters) {
    const a = report.adapters;
    lines.push(`## Adapters: an application made and thrown away ${a.cycles} times`, "", "With the SDK (and the same page with the SDK never started).", "");
    lines.push("| page | heap kept per cycle | listeners added per cycle | routers or apps still reachable |", "|---|---|---|---|");
    for (const [page, r] of Object.entries(a.lifecycles)) {
      lines.push(`| ${page} | ${r.sdk.heapPerCycle} B (${r.control.heapPerCycle}) | ${r.sdk.listenersPerCycle} (${r.control.listenersPerCycle}) | ${r.sdk.alive} of ${r.sdk.made} (${r.control.alive}) |`);
    }
    lines.push("", "## Adapters: Angular on zone.js", "", "| | stable after | turns of the zone: 6 s idle | 20 key presses | a click | a navigation |", "|---|---|---|---|---|---|");
    for (const [variant, z] of Object.entries(a.zone)) {
      lines.push(`| ${variant == "sdk" ? "with the SDK" : "SDK switched off"} | ${z.stableAt === undefined ? "never" : `${z.stableAt} ms`} | ${z.idle} | ${z.keys} | ${z.click} | ${z.navigation} |`);
    }
    lines.push("");
  }
  lines.push(failures.length ? `## FAILED\n\n${failures.map((f) => `- ${f}`).join("\n")}` : "All thresholds held.");
  return lines.join("\n");
}

// --- main ----------------------------------------------------------------------------------

mkdirSync(OUT, { recursive: true });
report.build = await buildSite();
const site = await startSite(SITE);
const collector = await startCollector();
let chrome;
try {
  chrome = await browser();
  report.chrome = chrome.version;
  await guard(chrome.cdp, site.url);
  const sections = { load, ops, flush: flushes, session, bfcache, storms };
  for (const name of ["load", "ops", "flush", "session", "bfcache", "storms"]) {
    if (!ONLY.includes(name)) continue;
    const t0 = Date.now();
    await sections[name](chrome.cdp, site.url, collector);
    console.error(`perf: ${name} done in ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  await chrome.close();
  chrome = undefined;
  if (ONLY.includes("soak")) await soak(site.url, collector);
  if (ONLY.includes("adapters")) await adapters(site.url, collector);
  if (ONLY.includes("diff")) await heapDiff(site.url, collector);
} finally {
  await chrome?.close();
  await site.close();
  await collector.close();
}
const md = markdown();
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
writeFileSync(join(OUT, "report.md"), md + "\n");
console.log(md);
process.exit(failures.length ? 1 : 0);
