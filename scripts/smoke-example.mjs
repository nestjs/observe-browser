// Drives examples/plain in real headless Chrome over the DevTools protocol:
// loads the page, clicks a slow button with the mouse (trusted input, for
// INP), logs a console warning, fetches, sends an XHR, navigates, presses
// Enter on a slower button (INP again, from the keyboard), throws, rejects,
// captures, goes home, times a checkout with custom spans, throws an error
// with a cause, sends a request that fails, then leaves the page (pagehide →
// sendBeacon). Expects the example on http://localhost:5180 with
// fake-backends.mjs behind it; prints what the page logged, then reads back
// what the fake ingest received and checks what errors and views carry - breadcrumbs on
// errors (`bc`), vitals attribution (`va`, as far as Chrome reports it) and
// asset timing (`a`) - and what travels apart: custom spans, the crash entry, causes,
// debug ids, the add-ons' HTTPError and click spans. Chrome gets a throwaway
// profile and a 60 s limit, and only the process started here is killed. It
// can reach this machine only: the example and its stand-ins are on localhost.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const url = process.env.EXAMPLE_URL || "http://localhost:5180/";
const profile = mkdtempSync(join(tmpdir(), "observe-smoke-"));
const child = spawn(
  chrome,
  [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    // Nothing but this machine: Chrome's own background requests are off, and
    // a request to any other host goes to a proxy on a closed port. (Not the
    // resolver rule e2e/perf/cdp.mjs adds to that: with it, Chrome 158 no
    // longer reports the product photo as this page's largest paint.)
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--no-pings",
    "--proxy-server=127.0.0.1:9",
    // A display that turns off must not hide the page mid-run.
    "--disable-backgrounding-occluded-windows",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ],
  { stdio: "ignore" },
);
const kill = setTimeout(() => finish(1, "timed out"), 60000);
function finish(code, message) {
  clearTimeout(kill);
  if (message) console.log(message);
  if (child.exitCode === null) child.kill("SIGKILL");
  setTimeout(() => {
    rmSync(profile, { recursive: true, force: true });
    process.exit(code);
  }, 300);
}

const portFile = join(profile, "DevToolsActivePort");
for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
const [port] = readFileSync(portFile, "utf8").split("\n");
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const console_ = [];
ws.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg);
  if (msg.method === "Runtime.consoleAPICalled") console_.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
  if (msg.method === "Runtime.exceptionThrown") console_.push(`exception: ${msg.params.exceptionDetails.exception?.description?.split("\n")[0]}`);
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const click = (button) => send("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(button)}).click()` });
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.result.value;
/** A mouse click as a user makes it: input Chrome trusts and times (INP). */
async function realClick(button) {
  const { x, y } = await evaluate(`(() => { const r = document.getElementById(${JSON.stringify(button)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}
/** Enter on a focused button, as a user presses it: a keyboard interaction that clicks it. */
async function realKeyPress(button) {
  await evaluate(`document.getElementById(${JSON.stringify(button)}).focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
}

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url });
await sleep(1500);
// The product photo from the API's reply is the largest paint the first click settles.
for (let i = 0; i < 50 && !(await evaluate("!!document.getElementById('product')?.complete")); i++) await sleep(100);
// Only this run's beacons count: the fake ingest keeps every one it got.
const { endpoint } = await evaluate("window.OBSERVE_EXAMPLE");
const before = (await (await fetch(`${endpoint}/__beacons`)).json()).length;
await realClick("slow");
await sleep(500);
for (const step of ["warn", "fetch", "xhr", "navigate", "key:slower", "fetch", "throw", "reject", "capture", "home", "checkout", "cause", "fail"]) {
  if (step.startsWith("key:")) {
    await realKeyPress(step.slice(4));
    await sleep(600);
  } else {
    await click(step);
    await sleep(300);
  }
}
const state = await send("Runtime.evaluate", { expression: "JSON.stringify({ trace: observe.currentTraceId(), log: document.getElementById('log').textContent })", returnByValue: true });
console.log("page:", state.result.result.value);
await sleep(6500); // one 5 s flush
await send("Page.navigate", { url: "about:blank" }); // pagehide → sendBeacon
await sleep(1500);
console.log("console:\n  " + console_.join("\n  "));

// What reached the fake ingest: breadcrumbs, attribution and asset timing first.
const beacons = (await (await fetch(`${endpoint}/__beacons`)).json()).slice(before);
const views = beacons.flatMap((b) => b.views);
const errors = beacons.flatMap((b) => b.errors);
const thrown = errors.find((e) => e.cls === "TypeError" && !e.h);
const kinds = new Set(thrown?.bc?.map((b) => b.k));
const assets = views.flatMap((v) => v.a ?? []);
const va = Object.assign({}, ...views.map((v) => v.va ?? {}));
const loadInp = views.find((v) => v.nav === "load")?.va?.inp;
const orderInp = views.find((v) => v.rt === "/orders/:id")?.va?.inp;
console.log(`\nbeacons: ${beacons.length}, views: ${views.length}, errors: ${errors.length}`);
console.log("uncaught TypeError's bc:\n  " + (thrown?.bc ?? []).map((b) => JSON.stringify(b)).join("\n  "));
console.log("va:\n  " + views.map((v) => `${v.nav} ${v.rt}: ${JSON.stringify(v.va ?? null)}`).join("\n  "));
console.log("a:\n  " + views.filter((v) => v.a).map((v) => `${v.rt}: ${JSON.stringify(v.a)}`).join("\n  "));
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
check(["click", "console", "fetch", "nav"].every((k) => kinds.has(k)), "the uncaught error's bc has click, console, fetch and nav entries");
check(thrown?.bc?.every((b, i, all) => b.o >= 0 && (i === 0 || b.o <= all[i - 1].o)), "bc is oldest first, offsets ms before the error");
check(thrown?.bc?.some((b) => b.k === "console" && b.lv === "warn" && b.m.startsWith("Order total missing")), "the console warning is a breadcrumb");
check(Object.keys(va).length > 0, `views carry va (${Object.keys(va).join(", ") || "none"})`);
check(loadInp?.it === "pointer" && loadInp.el === "button#slow.btn" && loadInp.pd >= 140, "the load view's va.inp is the mouse click: the slow button, its processing time");
check(orderInp?.it === "keyboard" && orderInp.el === "button#slower.btn" && orderInp.pd >= 280, "the order view's va.inp is the key press on the slower button");
check(assets.some((a) => /\/slow\/widget\.js$/.test(a.n) && !a.n.includes("?") && a.d >= 250), "a has the slow widget, query stripped");
const loadLcp = views.find((v) => v.nav === "load")?.va?.lcp;
const product = views.find((v) => v.nav === "load")?.t?.find((s) => s.n === "GET /api/products/:id");
check(
  /\/slow\/product\.svg$/.test(loadLcp?.u ?? "") && product && loadLcp.ttfb + loadLcp.rld >= product.so + product.d && loadLcp.ttfb + loadLcp.rld - (product.so + product.d) <= 100,
  `the load view's largest paint is the product photo, asked for within 100 ms of the API call that named it (${JSON.stringify({ lcp: loadLcp, call: product && { so: product.so, d: product.d } })})`,
);
check(
  views.some((v) => (v.t ?? []).some((s) => s.n === "GET /api/orders/:id" && /^button#fetch\b/.test(s.ui ?? ""))),
  "the fetch button's call names the click that started it (t[].ui)",
);
check(assets.some((a) => a.n === "/site.css" && a.k === "css" && a.rb === 1), "a has the render-blocking stylesheet, as a path");

// Custom spans, the crash entry, causes, debug ids and the add-ons.
const spans = beacons.flatMap((b) => b.spans ?? []);
const crashes = beacons.flatMap((b) => b.crashes ?? []);
const home = views.find((v) => v.nav === "push" && v.rt === "/");
const load = views.find((v) => v.nav === "load");
const span = (n) => spans.find((s) => s.n === n);
console.log("spans:\n  " + spans.map((s) => JSON.stringify(s)).join("\n  "));
check(
  spans.length === 4 && spans.every((s) => s.vid === home?.id && s.rt === "/"),
  "the checkout's four custom spans, in the beacon's own spans, under the home view",
);
check(
  span("price cart")?.pa === span("render checkout")?.s && span("apply coupon")?.pa === span("render checkout")?.s,
  "the children name their parent",
);
check(span("apply coupon")?.f === 1 && span("apply coupon")?.fc === "TypeError", "the failing span has f and its error's class");
check(JSON.stringify(span("render checkout")?.tg) === JSON.stringify({ "cart.size": 3, coupon: "SPRING", express: true }), "tags keep their types");
check(span("pay")?.d >= 25 && span("pay")?.op === "payment", "startSpan runs until end()");
check(crashes.length === 1 && crashes[0].lid === load?.id, "one crash entry, for the page load");
const caused = errors.find((e) => e.msg === "payment step failed");
check(caused?.h === false && caused?.cz?.[0]?.cls === "TypeError" && caused.cz[0].fr?.length > 0, "the uncaught error carries its cause");
const ids = new Set(errors.flatMap((e) => [...(e.fr ?? []), ...(e.cz ?? []).flatMap((c) => c.fr ?? [])]).map((f) => f.di));
check(ids.size === 1 && /^[0-9a-f-]{36}$/.test([...ids][0] ?? ""), `every frame has the bundle's debug id (${[...ids].join(", ")})`);
check(errors.every((e) => typeof e.url == "string" && e.url.startsWith("/")), "every error has the page's URL");
const failedRequest = errors.find((e) => e.cls === "HTTPError");
check(failedRequest?.msg === "GET /flaky/orders → 503" && failedRequest.h && failedRequest.tg?.status === "503", "failedRequests reports the 503, handled");
const clicks = views.flatMap((v) => (v.t ?? []).filter((s) => s.k === "click"));
check(clicks.some((s) => /^button#fetch\b/.test(s.n)) && clicks.some((s) => /^button#slow\b/.test(s.n)), `clickSpans spans the fetch and slow clicks (${clicks.map((s) => s.n).join(", ")})`);
finish(failed ? 1 : 0, failed ? `${failed} smoke check(s) failed` : "all smoke checks passed");
