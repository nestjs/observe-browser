/**
 * The core SDK on a page without a framework. The test hands it its options
 * in `window.__E2E__` (an init script, so they hold functions too) and drives
 * it with real clicks on the buttons below - their handlers live in this
 * bundle, so error frames point at code with a URL - or with the `e2e`
 * helpers through `page.evaluate` where no stack is read.
 */
import { observe, type ObserveIntegration, type ObserveOptions } from "@nestjs/observe-browser";
import * as addons from "@nestjs/observe-browser/addons";

interface Config {
  publicKey: string;
  endpoint: string;
  api: string;
  third: string;
  canary: string;
  options: Partial<ObserveOptions>;
  /** Add-ons by name (`failedRequests`, …), with their options. */
  addons?: Record<string, unknown>;
}

const cfg: Config = (window as any).__E2E__;
const integrations = Object.entries(cfg.addons || {}).map(
  ([name, options]) => (addons as unknown as Record<string, (o: unknown) => ObserveIntegration>)[name](options),
);
observe.init({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options, integrations });

// The app's own start-up call, while the page is still loading: a span on
// the load view, and a resource its asset timing must leave out (it is a fetch).
void fetch("/api/boot?ms=80").catch(() => {});

const $ = (id: string) => document.getElementById(id)!;
/** When each handler last ran, on the page's own clock: breadcrumb offsets are checked against these. */
const marks: Record<string, number> = {};
/** How many times each ran: a test's click has landed once its count moves. */
const counts: Record<string, number> = {};
const mark = (name: string) => {
  marks[name] = performance.now();
  counts[name] = (counts[name] || 0) + 1;
};
/** What the page itself saw of each error: the SDK's copy is checked against it. */
const seen: { kind: string; name?: string; message?: string; stack?: string }[] = [];
const keep = (kind: string, error: any) =>
  seen.push({ kind, name: error?.name, message: error?.message ?? String(error), stack: error?.stack });

interface Order {
  customer?: { id: string };
}

/** Throws a TypeError, worded the browser's own way. */
function renderOrder(order: Order): string {
  return order.customer!.id;
}

const blockFor = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

$("slow").addEventListener("click", function blockMainThread() {
  mark("slow");
  blockFor(150);
});

$("warn").addEventListener("click", () => {
  mark("warn");
  console.warn("Order total missing", { orderId: 8812, email: "jane@example.com" }, [1, 2]);
});

$("fetch").addEventListener("click", async () => {
  mark("fetch");
  await fetch(`/api/orders/8812;jsessionid=${cfg.canary}?coupon=SPRING&token=${cfg.canary}`);
  mark("fetched");
});

$("navigate").addEventListener("click", () => {
  mark("navigate");
  history.pushState({}, "", "/orders/8812");
});

$("throw").addEventListener("click", function throwLater() {
  mark("throw");
  setTimeout(function failLater() {
    mark("thrown");
    renderOrder({});
  });
});

$("reject").addEventListener("click", function rejectLater() {
  mark("reject");
  void Promise.reject(new RangeError("order total out of range"));
});

$("capture").addEventListener("click", function captureIt() {
  mark("capture");
  try {
    renderOrder({});
  } catch (err) {
    keep("captured", err);
    observe.captureError(err, { tags: { feature: "checkout", attempt: 2 } });
  }
});

/** Custom spans as a checkout would time itself: nested, tagged, one failing, one around a request. */
$("spans").addEventListener("click", async function runCheckout() {
  mark("spans");
  const render = observe.startSpan("render checkout", { op: "ui.render", tags: { "cart.size": 3, coupon: "SPRING", express: true } });
  observe.span(
    "price cart",
    (span) => {
      span.setTag("items", 3);
      blockFor(5);
    },
    { parent: render, op: "cart" },
  );
  try {
    observe.span("apply coupon", () => renderOrder({}), { parent: render });
  } catch (err) {
    keep("span", err);
  }
  render.end();
  await observe.span("load recommendations", () => fetch(`${cfg.api}/api/recommendations?ms=40`), { op: "http" });
  mark("spans done");
});

/** An error wrapping another that wraps the engine's own: a cause chain. */
$("cause").addEventListener("click", function chargeCard() {
  mark("cause");
  try {
    renderOrder({});
  } catch (err) {
    const payment = new Error("payment step failed", { cause: err });
    const checkout = new Error("checkout failed", { cause: payment });
    keep("cause", checkout);
    keep("cause.1", payment);
    keep("cause.2", err);
    observe.captureError(checkout);
  }
});

/** An error of a class of its own, two classes deep, with a field: Firefox starts its stack inside their constructors. */
class AppError extends Error {
  code = "E_APP";
}
class DeclinedError extends AppError {
  name = "DeclinedError";
}
$("declined").addEventListener("click", function declineCard() {
  mark("declined");
  const error = new DeclinedError("card declined");
  keep("declined", error);
  observe.captureError(error);
});

/** A request the backend answers 503: an error with the failedRequests add-on. */
$("fail").addEventListener("click", async function sendFailing() {
  mark("fail");
  await fetch(`${cfg.api}/api/orders/8812?status=503&ms=30`);
  mark("failed");
});

/** An error with fields of its own, a URL with the canary among them: extra data with the errorData add-on. */
$("data").addEventListener("click", function captureData() {
  mark("data");
  const error = Object.assign(new RangeError("order total out of range"), {
    code: "E_TOTAL",
    status: 409,
    retryable: true,
    url: `${cfg.api}/api/orders?token=${cfg.canary}`,
    details: { orderId: 8812 },
  });
  keep("data", error);
  observe.captureError(error);
});

addEventListener("error", (event) => keep("error", event.error));
addEventListener("unhandledrejection", (event) => keep("rejection", event.reason));

/**
 * A banner pushed in above the content after the page painted: a layout
 * shift. Tests click only once it is in (`__e2eSettled`): a click aimed
 * just before the shift lands where the button no longer is.
 */
setTimeout(() => {
  const banner = document.createElement("div");
  banner.id = "promo";
  banner.className = "promo-banner";
  banner.style.cssText = "height: 120px; background: #fef3c7";
  banner.textContent = "Free shipping on orders over 50";
  document.body.prepend(banner);
  requestAnimationFrame(() => ((window as any).__e2eSettled = true));
}, 300);

/** Sends one request the way the test describes it, and reports how it went. */
async function request(r: { via: "fetch" | "xhr"; url: string; method?: string; headers?: Record<string, string> }) {
  if (r.via === "fetch") {
    try {
      const res = await fetch(r.url, { method: r.method || "GET", headers: r.headers });
      return { status: res.status };
    } catch (err: any) {
      return { status: 0, error: String(err?.message || err) };
    }
  }
  return new Promise<{ status: number }>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open(r.method || "GET", r.url);
    for (const [k, v] of Object.entries(r.headers || {})) xhr.setRequestHeader(k, v);
    xhr.addEventListener("loadend", () => resolve({ status: xhr.status }));
    xhr.send();
  });
}

(window as any).e2e = {
  observe,
  marks,
  counts,
  seen,
  request,
  /** Several requests at once, all settled; `marks.settled` is when the last one did. */
  requests: async (list: Parameters<typeof request>[0][]) => {
    const results = await Promise.all(list.map(request));
    mark("settled");
    return results;
  },
  navigate(path: string, how: "push" | "replace" = "push") {
    if (how === "push") history.pushState({}, "", path);
    else history.replaceState({}, "", path);
  },
};
(window as any).__e2eReady = true;
