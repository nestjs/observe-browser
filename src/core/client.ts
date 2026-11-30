/** The public API: `init`, the one `observe` object, and taking it all down again. */
import {
  recordBreadcrumb,
  configureBreadcrumbs,
  resetBreadcrumbs,
  printable,
} from "./breadcrumbs/breadcrumbs";
import { instrumentClicks } from "./breadcrumbs/clicks";
import { instrumentConsole, resetConsole } from "./breadcrumbs/console";
import {
  configure,
  ingestUrl,
  log,
  ingestBase,
  started,
  stop,
} from "./context";
import { dropAll } from "./drop";
import { recordError, instrumentErrors, resetErrors } from "./errors/capture";
import { resetDebugIds } from "./errors/debug-ids";
import { keepForInit, noEarly, resetEarly, takeEarly } from "./errors/early";
import { resetHub } from "./hub/events";
import { installIntegrations } from "./hub/hub";
import { resetLimits } from "./limits";
import { instrumentFetch } from "./requests/fetch";
import { instrumentXhr } from "./requests/xhr";
import {
  grantConsent,
  refuseConsent,
  resetSession,
  setUser,
  startSession,
} from "./session/session";
import { startSpan } from "./spans/spans";
import { setQueue } from "./transport/queue";
import {
  flush,
  flushOnHide,
  resetSending,
  scheduleFlushes,
} from "./transport/send";
import type { CaptureErrorOptions, Observe, ObserveOptions } from "./types";
import { undoAll } from "./undo";
import { setClockOffset } from "./util/ids";
import { outsideZone } from "./util/zone";
import { instrumentHistory } from "./views/history";
import { resetInput } from "./views/input";
import { configureAssets, observeAssets } from "./views/resources";
import { forgetVitals, instrumentVitals } from "./views/vitals";
import {
  currentView,
  handleNavigation,
  resetViews,
  startFirstView,
} from "./views/views";

export { SDK_VERSION } from "./context";
export { STORAGE_KEY } from "./session/session";

function init(options: ObserveOptions): void {
  if (typeof window == "undefined" || typeof document == "undefined") return;

  if (started) {
    // One SDK a page: an adapter and the application may both call it.
    if (
      options?.publicKey &&
      ingestUrl !== ingestBase + encodeURIComponent(options.publicKey)
    ) {
      console.warn(
        "[observe] init() was called again with another publicKey, and ignored",
      );
    } else {
      log("init() called again: ignored");
    }

    return;
  }

  if (!options?.publicKey) {
    console.warn("[observe] init() needs a publicKey");
    return;
  }

  if (options.enabled === false) {
    // Switched off: nothing is kept for a start that will not come.
    noEarly();
    return;
  }

  for (const option of ["sampleRate", "errorSampleRate"] as const) {
    const value = options[option];

    if (value != null && +value !== +value)
      console.warn(`[observe] ${option} is not a number: using 1`);
  }

  // Never the reason an application fails to start: whatever goes wrong
  // here is undone and said, not thrown.
  try {
    outsideZone(() => setup(options));
  } catch (err) {
    teardown(true);
    console.warn("[observe] init() failed, and the SDK is off:", err);
  }
}

/**
 * Starts each part of the SDK, in an order that matters: web-vitals is
 * subscribed to before the listeners that send as the page is hidden (its
 * own has to run first, to report the final INP and CLS), and the errors
 * captured before `init` are reported last, into a running SDK.
 */
function setup(options: ObserveOptions): void {
  configure(options);
  if (startSession()) dropAll();
  configureBreadcrumbs();
  configureAssets();
  installIntegrations();

  startFirstView();

  if (typeof fetch == "function") instrumentFetch();
  if (typeof XMLHttpRequest == "function") instrumentXhr();
  instrumentHistory();
  instrumentErrors();

  instrumentClicks();
  instrumentConsole();
  observeAssets();
  instrumentVitals();
  scheduleFlushes();

  // What the application reported before the SDK started.
  for (const [value, handled, tags] of takeEarly())
    recordError(value, handled, tags);
}

/** The browser SDK's one instance. */
export const client: Observe = {
  init,
  setUser,
  captureError(error, options?: CaptureErrorOptions) {
    const handled = options?.handled ?? true;

    // Before `init`: kept, and reported when it runs.
    if (!started) return keepForInit(error, handled, options?.tags);
    recordError(error, handled, options?.tags);
  },
  setRoute(route) {
    // Names the view of the URL as it is now. A back or forward navigation
    // moves the URL before the SDK's popstate listener runs, and a router
    // whose listener came first settles and renders it in between: that
    // view starts here, then, not after its first requests.
    if (started && route) {
      handleNavigation("back", true);
      currentView.rt = String(route).slice(0, 200);
    }
  },
  span(name, fn, options) {
    const span = startSpan(name, options);
    let result: any;

    try {
      result = fn(span);
    } catch (err) {
      span.fail(err).end();
      throw err;
    }

    if (typeof result?.then == "function") {
      // The caller gets a promise that settles as theirs did, so a rejection
      // nobody handles is still reported as unhandled.
      return result.then(
        (value: unknown) => {
          span.end();
          return value;
        },
        (err: unknown) => {
          span.fail(err).end();
          throw err;
        },
      );
    }

    span.end();

    return result;
  },
  startSpan,
  addBreadcrumb(breadcrumb) {
    if (breadcrumb?.message != null) {
      recordBreadcrumb({
        k: "custom",
        m: printable(breadcrumb.message).slice(0, 200),
        lv: breadcrumb.level || "info",
      });
    }
  },
  currentTraceId: () => (started ? currentView.id : undefined),
  consent(granted) {
    if (!started) return;

    if (!granted) {
      refuseConsent();
      dropAll();
    } else if (grantConsent()) {
      dropAll();
    }
  },
  // The send under way first, then what is left: once it resolves, what
  // could be sent has been. Outside Angular's zone, like every send.
  flush: () => outsideZone(() => flush(true).then(() => flush(true))),
  close() {
    if (!started) return;

    // What is held goes as it would if the page were left.
    flushOnHide();
    teardown(true);

    // The application's word that recording is over: an error captured from
    // here on is not kept for a later `init`.
    noEarly();
  },
};

/**
 * Restores everything `init` patched and forgets all state: `close()`, and
 * the tests. `subscribed` keeps the note that web-vitals has been subscribed
 * to on this page, which nothing can undo; the tests, which replace
 * web-vitals between runs, leave it out.
 */
export function teardown(subscribed?: boolean): void {
  if (!subscribed) forgetVitals();
  stop();
  undoAll();
  resetEarly(!subscribed);
  resetLimits();
  resetSending();
  resetConsole();
  resetErrors();
  resetViews();
  resetInput();
  resetHub();
  setQueue([]);
  resetBreadcrumbs();
  resetSession();
  resetDebugIds();
  setClockOffset(0);
}
