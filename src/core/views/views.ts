/** Views: one per page load and per route change, and which of them is running. */
import {
  breadcrumbOptions,
  recordBreadcrumb,
} from "../breadcrumbs/breadcrumbs";
import { disabled, log, config } from "../context";
import { MAX_QUEUED } from "../limits";
import { otelTraceId } from "../requests/otel";
import { isSampled, consentState } from "../session/session";
import type { WireAsset, WireAttribution, WireSpan, WireView } from "../types";
import { on } from "../undo";
import { foldPath } from "../util/fold";
import { clockOffset, uuidv7 } from "../util/ids";
import { maskUrl } from "../util/mask";
import { clampRate, round } from "../util/numbers";
import { perfNow } from "../util/time";
import { outsideZone } from "../util/zone";

export interface View {
  id: string;
  /** The trace id as `traceparent` carries it: 32 hex digits. */
  hexId: string;
  rt: string;
  url: string;
  /** What a navigation must change to start a new view. */
  urlKey: string;
  nav: WireView["nav"];
  /** Start and end on the performance timeline. */
  start: number;
  /**
   * The start in epoch milliseconds, read from `Date` when the view starts:
   * the performance timeline can stand still while the machine sleeps, so
   * `timeOrigin + st` would put a long-open tab's ids hours in the past.
   */
  startedAt: number;
  end?: number;
  vit: NonNullable<WireView["vit"]>;
  ld?: number;
  t: WireSpan[];
  /** Requests in flight, and when the last one ended. */
  inFlight: number;
  lastRequestEnd?: number;
  /**
   * The time some request of the view was in flight (`fm`), as a sum: a
   * stretch starts at `busySince` when `inFlight` leaves 0 and is added when it comes
   * back. A list of intervals would grow with each pause in a view's
   * traffic - by one an hour every few seconds on a view that polls.
   */
  busySince?: number;
  fm?: number;
  /**
   * Sent, or dropped; nothing is added to it after. A view reaches the wire
   * at most once: every copy received is stored as a view of its own.
   */
  done?: boolean;
  /**
   * Sent while it was still open (the tab was hidden): when, on the
   * performance timeline, or when the page was shown again if that came
   * later. What happens next on its URL starts a view of its own from then:
   * see `handleNavigation`.
   */
  sentOpenAt?: number;
  /**
   * Left out by `viewSampleRate`: done from the start, and unlike a view
   * that was sent, its spans and its load's crash entry are not sent
   * either, and its requests carry the unsampled flags.
   */
  sampledOut?: boolean;
  tries: number;
  /** Errors per class and message, to cap a loop throwing the same one; `errorKinds` keys so far. */
  errorCounts: Record<string, number>;
  errorKinds?: number;
  /** Errors queued to send while it was the current view (`ec`). */
  ec?: number;
  /** Custom spans queued that started in it. */
  spanCount?: number;
  /** Its route settle is decided: loaded at `ld`, or with nothing to wait for. */
  settled?: boolean;
  va?: WireAttribution;
  /** Candidate assets, the best `maxAssets` picked when the view is sent. */
  a: WireAsset[];
}

export let views: View[] = [];
export let currentView: View;

/** The view the current document load (or bfcache restore) belongs to. */
export let documentView: View;

/** The view `init` starts: the document load, whose assets end at its load event. */
export let firstView: View;

/** The page's URL as views and errors send it: a path, its query's credentials masked. */
export const pageUrl = (): string =>
  maskUrl(location.pathname + location.search + location.hash).slice(0, 512);

/** The path, plus a hash router's `#/route`. */
const locationKey = (): string =>
  location.pathname +
  (/^#!?\//.test(location.hash) ? location.hash.replace(/\?.*/, "") : "");

/**
 * Starts a view at `start`. With `from`, it carries on from a view that was
 * sent while still open: same route name, no draw of its own (that view was
 * kept), no navigation breadcrumb, and nothing to settle.
 */
export function startView(
  nav: WireView["nav"],
  start: number,
  from?: View,
): View {
  const previous = currentView;

  if (previous) {
    previous.end = start;
    previous.sentOpenAt = undefined;
    if (previous != documentView) settleRoute(previous, start);
  }

  const otel = otelTraceId();
  const wall = Date.now() - (perfNow() - start);
  const id = otel || uuidv7(Math.floor(wall + clockOffset()));
  const key = locationKey();

  const view: View = {
    id,
    hexId: otel || id.replace(/-/g, ""),
    rt: from ? from.rt : routeFor(key),
    url: pageUrl(),
    urlKey: key,
    nav,
    start,
    startedAt: wall,
    vit: {},
    t: [],
    inFlight: 0,
    tries: 0,
    errorCounts: {},
    a: [],
    done: consentState === "denied" || disabled || !isSampled(),
    settled: !!from,
  };

  // Current before a hook runs: a request, error, span or route the hook
  // starts is this view's, and starts no other.
  currentView = view;

  // Within a recorded session, each view is decided once, as it starts.
  if (!view.done && !from && !drawnByViewSampleRate(view)) {
    view.done = view.sampledOut = true;
  }

  views.push(view);

  if (previous && !from && breadcrumbOptions.navigation !== false) {
    recordBreadcrumb({ k: "nav", f: previous, v: view });
  }

  pruneViews();
  log("view", nav, view.rt, id);

  return view;
}

/** The route a view starts with, until an adapter names it: its path folded, or a hash router's route. */
function routeFor(key: string): string {
  const hashAt = key.indexOf("#");

  return foldPath(hashAt < 0 ? key : key.slice(hashAt).replace(/^#!?/, ""));
}

/**
 * `viewSampleRate`'s draw for a view: whether it is kept. A rate, or a
 * function of the view that returns one; a function that throws keeps it.
 */
function drawnByViewSampleRate(view: View): boolean {
  const rate = config.viewSampleRate;
  let sampleRate: number | undefined;

  try {
    sampleRate =
      typeof rate == "function"
        ? rate({ route: view.rt, url: view.url, navigation: view.nav })
        : rate;
  } catch {}

  return Math.random() < clampRate(sampleRate);
}

/**
 * Keeps every view not yet sent and the last 10 sent, which late vitals
 * are still matched against; past MAX_QUEUED unsent, the oldest are dropped.
 */
function pruneViews(): void {
  let kept = 0;
  let waiting = 0;

  for (let i = views.length - 1; i >= 0; i--) {
    const old = views[i];

    if (!old.done && ++waiting > MAX_QUEUED) old.done = true;
    if (old.done && ++kept > 10) views.splice(i, 1);
  }
}

/**
 * Starts the view of the URL as it is now, if it has none yet. On the same
 * URL, a view that was sent while still open (its tab was hidden) is over:
 * what the page does next (`active`: a request, a click, an error, a span,
 * a route name) starts a view of its own, a `back` view from when the page
 * was shown again. Without it, nothing after the first tab switch would be
 * recorded until the next route change.
 *
 * Only while the page is visible, and never for a history call alone: what
 * a page does as it is hidden or while it stays hidden (a router saving its
 * scroll position, an analytics request, a poll) starts no view, or every
 * tab switch would add one.
 */
export function handleNavigation(nav: WireView["nav"], active?: boolean): void {
  if (locationKey() === currentView.urlKey) {
    if (
      active &&
      currentView.sentOpenAt != null &&
      config.viewOnReturn !== false &&
      document.visibilityState != "hidden"
    ) {
      startView("back", currentView.sentOpenAt, currentView);
    }

    return;
  }

  const view = startView(nav, perfNow());

  const tick = (): void => {
    if (view === currentView && !settleRoute(view, perfNow()))
      setTimeout(tick, 100);
  };

  // Outside Angular's zone: ten of these a navigation would be ten change detections.
  outsideZone(() => setTimeout(tick, 100));
}

/**
 * Route settle: a soft navigation's view has loaded once the requests it
 * started in its first second have all ended and none has started for
 * 100 ms. Checked every 100 ms while it runs, and once more when it closes:
 * a view left after it settled has its load time even between two checks.
 * Whether there is nothing more to wait for.
 */
function settleRoute(view: View, time: number): boolean {
  if (view.done || view.settled || time - view.start > 10000) return true;

  if (
    !view.inFlight &&
    (view.lastRequestEnd
      ? time - view.lastRequestEnd >= 100
      : time - view.start > 1000)
  ) {
    if (view.lastRequestEnd) view.ld = round(view.lastRequestEnd - view.start);
    return (view.settled = true);
  }

  return false;
}

/** The view running at `t` on the performance timeline. */
export function viewAt(time: number): View | undefined {
  for (let i = views.length - 1; i >= 0; i--) {
    const view = views[i];

    if (view.start <= time)
      return time < (view.end ?? Infinity) ? view : undefined;
  }
}

/** `init`: the view of the document load, and when that load ended. */
export function startFirstView(): void {
  const navigation = performance.getEntriesByType?.("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;

  firstView = documentView = startView(
    navigation?.type == "reload"
      ? "reload"
      : navigation?.type == "back_forward"
        ? "back"
        : "load",
    0,
  );

  const load = documentView;

  const loaded = (atEvent: boolean) => {
    if (load.done) return;

    const timing = performance.getEntriesByType?.("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;

    if (timing && timing.loadEventEnd > 0) load.ld = round(timing.loadEventEnd);
    else if (atEvent) load.ld = round(perfNow());
  };

  if (document.readyState == "complete") loaded(false);
  else on(window, "load", () => setTimeout(() => loaded(true)));
}

/** The page came back from the back/forward cache: a view of its own, and the load that vitals now belong to. */
export function restoredFromCache(timeStamp: number): void {
  documentView = startView("back", timeStamp);
}

export function resetViews(): void {
  currentView = firstView = documentView = undefined!;
  views = [];
}
