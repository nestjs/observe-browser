// Drives examples/plain in real headless Chrome over the DevTools protocol,
// against whatever ingest and backend the example is served with - the real
// API and Nest backend in the browser stack e2e. The steps are
// scripts/smoke-example.mjs's: load, a mouse click on a slow button (INP), a
// console warning, a fetch and an XHR to the backend, a pushState navigation,
// Enter on a slower button (keyboard INP), another fetch, an uncaught throw,
// an unhandled rejection, a captured error, then observe.flush() - so the
// three errors leave while their view is still open, as the 5 s timer usually
// sends them anyway, but every time - and a navigation home.
//
// Three more steps follow on the home view, after the others, so
// the load and order views get nothing new but the add-ons' click spans
// (k: "click", never propagated):
//   - "checkout": four custom spans - "render checkout" (op ui.render, tags
//     cart.size 3, coupon SPRING, express true), its children "price cart"
//     (tag items 3) and "apply coupon" (failed, fc TypeError), and "pay"
//     from startSpan (op payment, tag provider stripe);
//   - "cause": an uncaught Error "payment step failed" whose cause is the
//     engine's TypeError; the load's crash entry is already in, from the
//     order view's throw;
//   - "fail": GET /flaky/orders, which the example's own server answers 503:
//     a handled HTTPError "GET /flaky/orders → 503" (failedRequests), and a
//     propagated fetch span the backend never sees.
//
// Two phases, so a harness can tell the SDK's two transports apart:
//   1. after the steps, one 5 s timer flush: the closed views and the errors
//      go by fetch, whose reply the page reads;
//   2. leaving the page (pagehide): the view still open goes by sendBeacon.
// With HOLD=stdin it prints {"phase":"flushed",…} and waits for a line on
// stdin before phase 2, for the harness to look at what arrived.
//
// Prints one JSON line per phase on stdout; everything else on stderr.
//
//   EXAMPLE_URL=http://localhost:5190/ [HOLD=stdin] [CHROME_PATH=…] node e2e/backend/drive-example.mjs
//
// Chrome gets a throwaway profile and a 120 s limit; only the process
// started here is killed.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const url = process.env.EXAMPLE_URL || "http://localhost:5190/";
const hold = process.env.HOLD === "stdin";
const profile = mkdtempSync(join(tmpdir(), "observe-e2e-"));
const child = spawn(
  chrome,
  [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--no-pings",
    // A display that turns off must not hide the page: the SDK would send the open view there and then.
    "--disable-backgrounding-occluded-windows",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ],
  { stdio: "ignore" },
);
const kill = setTimeout(() => finish(1, "timed out"), 120_000);
// Stopped from outside: take Chrome down with it, never leave it running.
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => finish(1, `stopped by ${signal}`));
function finish(code, message) {
  clearTimeout(kill);
  if (message) console.error(message);
  if (child.exitCode === null) child.kill("SIGKILL");
  setTimeout(() => {
    rmSync(profile, { recursive: true, force: true });
    process.exit(code);
  }, 300);
}

const portFile = join(profile, "DevToolsActivePort");
for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
if (!existsSync(portFile)) finish(1, "Chrome did not start");
const [port] = readFileSync(portFile, "utf8").split("\n");
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const consoleLines = [];
const exceptions = [];
ws.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg);
  if (msg.method === "Runtime.consoleAPICalled") {
    consoleLines.push(msg.params.args.map((a) => (a.type === "object" ? JSON.stringify(a.preview?.properties?.map((p) => [p.name, p.value]) ?? a.description) : (a.value ?? a.description))).join(" "));
  }
  if (msg.method === "Runtime.exceptionThrown") exceptions.push(msg.params.exceptionDetails.exception?.description?.split("\n")[0]);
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
const traceId = () => evaluate("observe.currentTraceId()");
const route = () => evaluate("location.pathname");

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url });
await sleep(1500);
// The product photo the page loads from the API's reply is its largest paint,
// which the first click below settles: wait until it has painted.
for (let i = 0; i < 50 && !(await evaluate("!!document.getElementById('product')?.complete")); i++) await sleep(100);
const views = [{ step: "load", route: await route(), traceId: await traceId() }];
await realClick("slow");
await sleep(500);
for (const step of ["warn", "fetch", "xhr", "navigate", "key:slower", "fetch", "throw", "reject", "capture", "flush", "home", "checkout", "cause", "fail"]) {
  if (step.startsWith("key:")) {
    await realKeyPress(step.slice(4));
    await sleep(600);
  } else {
    await click(step);
    await sleep(300);
  }
  if (step === "navigate" || step === "home") views.push({ step, route: await route(), traceId: await traceId() });
}
const pageLog = await evaluate("document.getElementById('log').textContent");
await sleep(6500); // one 5 s timer flush: closed views and errors, by fetch
const flushedAt = new Date().toISOString();
console.log(JSON.stringify({ phase: "flushed", at: flushedAt, url, views, pageLog: pageLog.split("\n").filter(Boolean), console: consoleLines.slice(), exceptions: exceptions.slice() }));
if (hold) {
  const lines = createInterface({ input: process.stdin });
  // A line, or stdin closing because the harness went away: either way, on.
  await new Promise((resolve) => {
    lines.once("line", resolve);
    lines.once("close", resolve);
  });
  lines.close();
}
await send("Page.navigate", { url: "about:blank" }); // pagehide: the open view, by sendBeacon
await sleep(1500);
console.log(JSON.stringify({ phase: "hidden", at: new Date().toISOString(), console: consoleLines.slice(), exceptions: exceptions.slice() }));
finish(0);
