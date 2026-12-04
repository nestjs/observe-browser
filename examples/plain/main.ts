/**
 * The end-to-end check's page: the core SDK with no framework, a fetch and
 * an XHR to a backend (same origin through serve.mjs's /api proxy, or a
 * cross-origin API listed in tracePropagationTargets), a pushState
 * navigation, and errors thrown three ways. Built with source maps for
 * `observe-browser sourcemaps upload`.
 *
 * It also gives the SDK something to report: a slow widget
 * script and a render-blocking stylesheet (asset timing), a banner pushed in
 * late (CLS), a click handler that blocks the main thread (INP), and a
 * console warning (a breadcrumb, with the clicks, requests and navigations
 * before an error).
 *
 * And: custom spans (nested, tagged, one failing, one from
 * startSpan), an uncaught error with a cause chain, and the failedRequests
 * and clickSpans add-ons, with a request that fails. build.mjs injects debug
 * ids into the bundle and its map, so its frames carry `di`.
 */
import { observe } from "@nestjs/observe-browser";
import { clickSpans, failedRequests } from "@nestjs/observe-browser/addons";

declare const __RELEASE__: string;

interface ExampleConfig {
  publicKey?: string;
  endpoint?: string;
  /** A cross-origin backend, e.g. http://localhost:3001; empty = same origin. */
  apiUrl?: string;
}

const config: ExampleConfig = (window as any).OBSERVE_EXAMPLE ?? {};
const api = (config.apiUrl ?? "").replace(/\/+$/, "");

observe.init({
  publicKey: config.publicKey ?? "pk_missing",
  endpoint: config.endpoint,
  release: __RELEASE__,
  environment: "e2e",
  // On top of the page's own origin. Not an empty list: that sends the trace headers nowhere.
  tracePropagationTargets: api ? [api] : undefined,
  // A 5xx becomes a handled HTTPError; a click that sent requests or took long, a span of its view.
  integrations: [failedRequests(), clickSpans()],
  debug: true,
});

const $ = (id: string) => document.getElementById(id)!;
const log = (line: string) => {
  $("log").textContent = `${new Date().toISOString().slice(11, 23)} ${line}\n` + $("log").textContent;
};
const show = () => {
  $("trace").textContent = observe.currentTraceId() ?? "-";
  $("route").textContent = location.pathname;
};
const orderId = () => String(1000 + Math.floor(Math.random() * 9000));

interface Order {
  customer?: { id: string };
}

/** Throws a TypeError on purpose: the frame to symbolicate. */
function renderOrder(order: Order): string {
  return order.customer!.id;
}

// A third-party-style widget that takes 300 ms: part of the load view's assets.
const widget = document.createElement("script");
widget.src = `${api}/slow/widget.js?ms=300&shop=12`;
document.head.append(widget);

// A product photo whose URL comes from the API: the page's largest paint waits
// on that call, as a product page's does (the dashboard follows the wait into
// the Nest operation that answered it).
void fetch(`${api}/api/products/42`)
  .then((res) => res.json())
  .then((product: { image?: string }) => {
    if (!product.image) return;
    const img = document.createElement("img");
    img.id = "product";
    img.alt = "";
    img.width = 900;
    img.height = 500;
    img.src = `${api}${product.image}`;
    document.body.append(img);
  })
  .catch(() => {});

// A banner pushed in above the content once the page has painted: a layout shift.
setTimeout(() => {
  const banner = document.createElement("div");
  banner.className = "promo-banner";
  banner.textContent = "Free shipping on orders over 50";
  document.body.prepend(banner);
}, 300);

$("warn").addEventListener("click", () => {
  console.warn("Order total missing", { orderId: orderId() });
  log("warned");
});

/** Work in a click handler: an interaction INP attribution explains. */
const blockFor = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

$("slow").addEventListener("click", function blockMainThread() {
  blockFor(150);
  log("slow click handled");
});

$("slower").addEventListener("click", function blockLonger() {
  blockFor(300);
  log("slower click handled");
});

$("fetch").addEventListener("click", async () => {
  const res = await fetch(`${api}/api/orders/${orderId()}`).catch((e: Error) => e);
  log(res instanceof Response ? `fetch ${res.status} ${res.url}` : `fetch failed: ${res.message}`);
});

$("xhr").addEventListener("click", () => {
  const xhr = new XMLHttpRequest();
  xhr.open("GET", `${api}/api/orders/${orderId()}?token=hidden`);
  xhr.addEventListener("loadend", () => log(`xhr ${xhr.status}`));
  xhr.send();
});

$("navigate").addEventListener("click", () => {
  history.pushState({}, "", `/orders/${orderId()}`);
  observe.setRoute("/orders/:id");
  show();
  log(`navigated, view ${observe.currentTraceId()}`);
});

$("home").addEventListener("click", () => {
  history.pushState({}, "", "/");
  show();
});

$("throw").addEventListener("click", () => {
  setTimeout(() => renderOrder({}));
  log("threw a TypeError");
});

$("reject").addEventListener("click", () => {
  void Promise.reject(new RangeError("order total out of range"));
  log("rejected a promise");
});

$("capture").addEventListener("click", () => {
  try {
    renderOrder({});
  } catch (err) {
    observe.captureError(err, { tags: { feature: "example" } });
    log("captured a handled error");
  }
});

/** A checkout timed by custom spans: a parent with tags, a child, one that fails, one from startSpan. */
$("checkout").addEventListener("click", async () => {
  const render = observe.startSpan("render checkout", { op: "ui.render", tags: { "cart.size": 3, coupon: "SPRING", express: true } });
  observe.span("price cart", (span) => {
    span.setTag("items", 3);
    blockFor(5);
  }, { parent: render, op: "cart" });
  try {
    observe.span("apply coupon", () => renderOrder({}), { parent: render, op: "cart" });
  } catch {
    // The span is failed, with the TypeError's class; the page carries on.
  }
  render.end();
  const pay = observe.startSpan("pay", { op: "payment", tags: { provider: "stripe" } });
  await new Promise((resolve) => setTimeout(resolve, 25));
  pay.end();
  log("timed the checkout: 4 spans");
});

/** An uncaught error whose cause is the engine's own TypeError: a cause chain. */
$("cause").addEventListener("click", () => {
  setTimeout(function chargeCard() {
    try {
      renderOrder({});
    } catch (err) {
      throw new Error("payment step failed", { cause: err });
    }
  });
  log("threw an error with a cause");
});

/** A request the example's server answers 503: an HTTPError, by the failedRequests add-on. */
$("fail").addEventListener("click", async () => {
  const res = await fetch("/flaky/orders").catch((e: Error) => e);
  log(res instanceof Response ? `flaky ${res.status}` : `flaky failed: ${res.message}`);
});

$("flush").addEventListener("click", async () => {
  await observe.flush();
  log("flushed");
});

addEventListener("popstate", show);
(window as any).observe = observe;
show();
