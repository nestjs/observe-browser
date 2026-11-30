// Captures Error.stack from the engines the parser has to read and writes
// them, verbatim, to src/core/errors/__fixtures__/stacks.json:
//   - Chrome (V8), headless, from a page on a local server;
//   - Firefox (SpiderMonkey), headless, the same page;
//   - JavaScriptCore - Safari's engine - through macOS's `jsc` shell.
// Each browser gets a throwaway profile and a 30 s limit, and only the
// process this script started is killed.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = new URL("./stack-capture/", import.meta.url);
const app = readFileSync(new URL("app.js", here), "utf8");
const out = new URL("../src/core/errors/__fixtures__/stacks.json", import.meta.url);

const BROWSERS = {
  chrome: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    (url, profile) => ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, url],
  ],
  firefox: [
    "/Applications/Firefox.app/Contents/MacOS/firefox",
    (url, profile) => ["--headless", "--no-remote", "--profile", profile, url],
  ],
};

function captureBrowser(name) {
  const [binary, args] = BROWSERS[name];
  if (!existsSync(binary)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const profile = mkdtempSync(join(tmpdir(), `observe-stacks-${name}-`));
    let child;
    let timer;
    const finish = (result) => {
      clearTimeout(timer);
      server.close();
      if (child && child.exitCode === null) child.kill("SIGKILL");
      setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
      resolve(result);
    };
    const server = createServer((req, res) => {
      if (req.method === "POST" && req.url === "/report") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          res.end("ok");
          finish(JSON.parse(body));
        });
        return;
      }
      if (req.url === "/app.js") {
        res.setHeader("content-type", "text/javascript");
        return res.end(app);
      }
      res.setHeader("content-type", "text/html");
      res.end('<!doctype html><title>stacks</title><script src="/app.js"></script>');
    });
    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}/`;
      child = spawn(binary, args(url, profile), { stdio: "ignore" });
      child.on("error", () => finish(null));
      timer = setTimeout(() => finish(null), 30000);
    });
  });
}

function captureJsc() {
  const jsc = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc";
  if (!existsSync(jsc)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const script = new URL("app.js", here).pathname;
    const child = spawn(jsc, [script], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.on("close", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout.trim().split("\n").pop()));
      } catch {
        resolve(null);
      }
    });
  });
}

const result = {
  chrome: await captureBrowser("chrome"),
  firefox: await captureBrowser("firefox"),
  javascriptcore: await captureJsc(),
};
for (const [engine, value] of Object.entries(result)) {
  console.log(engine, value ? `${Object.keys(value.cases).length} cases, ${value.ua}` : "NOT CAPTURED");
}
// The jsc shell names the script by its path on this machine: written as
// `/app/…`, so a capture carries nothing of where it was taken.
const checkout = new URL("../", import.meta.url).pathname.replace(/\/$/, "");
writeFileSync(out, JSON.stringify(result, null, 2).split(checkout).join("/app") + "\n");
