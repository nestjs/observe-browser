// Installed Google Chrome, driven over the DevTools protocol, for the perf
// harness. Raw CDP rather than Playwright: Playwright starts Chromium with
// the back/forward cache off (`--disable-back-forward-cache`) and holds
// handles to console arguments, and both would skew what is measured here.
//
// Nothing the page does can leave this machine: every request to another
// host goes to a closed proxy port (loopback bypasses the proxy), and no
// other host name resolves. Chrome gets a throwaway profile and a time
// limit; only the process started here is ever killed.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FLAGS = [
  "--headless=new",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--no-pings",
  "--disable-extensions",
  "--disable-default-apps",
  "--mute-audio",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--window-size=1280,800",
  // The loopback guard: port 9 is closed, so a request to any other host fails.
  "--proxy-server=127.0.0.1:9",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
  "--remote-debugging-port=0",
];

/** A Chrome of its own, and a CDP session on its one page. */
export async function launchChrome({ limitMs = 20 * 60_000 } = {}) {
  if (!existsSync(CHROME)) throw new Error(`no Chrome at ${CHROME} (set CHROME_PATH)`);
  const profile = mkdtempSync(join(tmpdir(), "observe-perf-"));
  const child = spawn(CHROME, [...FLAGS, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let ws;
  let closed = false;
  const limit = setTimeout(() => {
    console.error(`perf: Chrome passed its ${limitMs / 1000} s limit`);
    void close().then(() => process.exit(1));
  }, limitMs);
  async function close() {
    if (closed) return;
    closed = true;
    clearTimeout(limit);
    try {
      ws?.close();
    } catch {
      // Already gone.
    }
    if (child.exitCode === null) child.kill("SIGKILL");
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
  try {
    const portFile = join(profile, "DevToolsActivePort");
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
    if (!existsSync(portFile)) throw new Error("Chrome did not start");
    const [port] = readFileSync(portFile, "utf8").split("\n");
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("CDP socket failed")), { once: true });
    });
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    return { cdp: new Cdp(ws), close, version: version.Browser };
  } catch (error) {
    await close();
    throw error;
  }
}

export class Cdp {
  #ws;
  #id = 0;
  #pending = new Map();
  #listeners = new Map();

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener("message", ({ data }) => {
      const msg = JSON.parse(String(data));
      if (msg.id) {
        const p = this.#pending.get(msg.id);
        if (!p) return;
        this.#pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.#listeners.get(msg.method) || []) fn(msg.params);
      }
    });
  }

  send(method, params = {}, timeout = 120_000) {
    return new Promise((resolve, reject) => {
      const id = ++this.#id;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method}: no answer in ${timeout} ms`));
      }, timeout);
      this.#pending.set(id, { resolve, reject, timer, method });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    const list = this.#listeners.get(method) || [];
    list.push(fn);
    this.#listeners.set(method, list);
    return () => this.#listeners.set(method, (this.#listeners.get(method) || []).filter((f) => f !== fn));
  }

  waitFor(method, predicate = () => true, timeout = 30_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`no ${method} in ${timeout} ms`));
      }, timeout);
      const off = this.on(method, (params) => {
        if (!predicate(params)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  /** Evaluates in the page, awaiting a promise, and returns the value. */
  async eval(expression, timeout = 120_000) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeout);
    if (r.exceptionDetails) {
      throw new Error(`page threw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r.result.value;
  }

  /** Navigates and waits for the load event. */
  async goto(url, timeout = 30_000) {
    const loaded = this.waitFor("Page.loadEventFired", () => true, timeout);
    const r = await this.send("Page.navigate", { url });
    if (r.errorText) throw new Error(`navigate ${url}: ${r.errorText}`);
    await loaded;
  }

  /** A mouse click as a user makes one: input Chrome trusts and times (INP). */
  async click([x, y]) {
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  /**
   * The page's heap after two full collections, with the DOM counters.
   * Console entries are discarded first: the inspector keeps what was
   * logged and thrown, which would otherwise read as the page's own.
   */
  async heap() {
    await this.send("Runtime.discardConsoleEntries");
    await this.send("HeapProfiler.collectGarbage");
    await sleep(30);
    await this.send("HeapProfiler.collectGarbage");
    const { usedSize } = await this.send("Runtime.getHeapUsage");
    const { nodes, jsEventListeners, documents } = await this.send("Memory.getDOMCounters");
    return { heap: usedSize, nodes, listeners: jsEventListeners, documents };
  }

  /** Main-thread totals so far (s): every task, and the script within them. */
  async metrics() {
    const { metrics } = await this.send("Performance.getMetrics");
    const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
    return { task: m.TaskDuration, script: m.ScriptDuration, layout: m.LayoutDuration, style: m.RecalcStyleDuration };
  }

  /** Events of a trace taken while `fn` runs. */
  async trace(fn, categories = "devtools.timeline,v8.execute") {
    const events = [];
    const off = this.on("Tracing.dataCollected", ({ value }) => events.push(...value));
    const done = this.waitFor("Tracing.tracingComplete", () => true, 60_000);
    await this.send("Tracing.start", { traceConfig: { includedCategories: categories.split(",") }, transferMode: "ReportEvents" });
    try {
      await fn();
    } finally {
      await this.send("Tracing.end");
      await done;
      off();
    }
    return events;
  }
}
