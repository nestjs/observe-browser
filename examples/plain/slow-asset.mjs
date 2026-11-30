// A static asset that takes its time, for asset timing (`views[].a`):
// GET /slow/<name>.<js|css|png>?ms=<delay> answers after `ms` (default 300)
// with a small body of the extension's type. `Timing-Allow-Origin` lets a
// cross-origin page read its transfer size.
const TYPES = {
  js: ["text/javascript", "window.__slowWidget = (window.__slowWidget || 0) + 1;\n"],
  css: ["text/css", ".slow-asset { color: inherit; }\n"],
  png: ["image/png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64")],
  // A product photo the size a page's largest paint is: 900 x 500.
  svg: ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"><rect width="900" height="500" fill="#d8dee9"/></svg>'],
};

/** Answers a /slow/ request and returns true, or returns false for any other path. */
export function serveSlowAsset(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (!url.pathname.startsWith("/slow/")) return false;
  const [type, body] = TYPES[url.pathname.split(".").pop()] || TYPES.js;
  const ms = Math.min(5000, Number(url.searchParams.get("ms") || 300));
  setTimeout(() => {
    res.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "timing-allow-origin": "*",
    });
    res.end(body);
  }, ms);
  return true;
}
