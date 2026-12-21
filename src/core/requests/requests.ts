/** A fetch or XHR as the SDK follows it: from the call to the span on its view. */
import {
  breadcrumbOptions,
  recordBreadcrumb,
} from "../breadcrumbs/breadcrumbs";
import { disabled, config, ingestBase, started } from "../context";
import { emit } from "../hub/events";
import { isSampled, consentState } from "../session/session";
import type { WireSpan } from "../types";
import { foldPath, matches } from "../util/fold";
import { spanId } from "../util/ids";
import { maskUrl } from "../util/mask";
import { round } from "../util/numbers";
import { perfNow } from "../util/time";
import { lastInput, type UserInput } from "../views/input";
import { currentView, handleNavigation, type View } from "../views/views";

const MAX_REQUEST_SPANS = 50;

/** `version-traceid-parentid-flags`; the version is never `ff`. */
export const TRACEPARENT =
  /^(?!ff)[0-9a-f]{2}-((?!0{32})[0-9a-f]{32})-((?!0{16})[0-9a-f]{16})-[0-9a-f]{2}/;

export interface TrackedRequest {
  view: View;
  start: number;
  method: string;
  url: URL;
  /** Whether it is a propagation target. */
  propagate: boolean;
  id: string;
  /** The click or key press that started it (`WireSpan.ui`). */
  input?: UserInput;
}

export function beginRequest(
  method: string,
  raw: string,
): TrackedRequest | undefined {
  if (!started || consentState === "denied" || disabled) return;

  // As the browser resolves it: against the page's <base>, if there is one.
  const url = new URL(raw, document.baseURI);

  if (url.href.startsWith(ingestBase) || matches(config.ignoreUrls, url.href))
    return;

  // The view of the URL it starts on: see setRoute.
  handleNavigation("back", true);

  const targets = config.tracePropagationTargets;
  const start = perfNow();

  if (!currentView.inFlight++) currentView.busySince = start;

  return {
    view: currentView,
    start,
    method: (method || "GET").toUpperCase(),
    url,
    // Not while consent is pending: a trace header leaves the page too.
    // The page's own origin always, plus the targets the app lists: a list
    // that replaced it took the headers off same-origin calls for whoever
    // listed only their API. An empty list is the way to send them nowhere.
    propagate:
      consentState === "granted" &&
      (!targets || targets.length > 0) &&
      (url.origin === location.origin || matches(targets, url.href)),
    id: spanId(),
    // In the same view only: a link's click is not what the next page loads.
    input:
      lastInput && lastInput.v == currentView && start - lastInput.t < 1001
        ? lastInput
        : undefined,
  };
}

/**
 * Flagged sampled only while the request's span can still be recorded: not
 * in a view that was left out, nor in one already sent or dropped (a poll in
 * a hidden tab), whose span exists nowhere for a backend to hang its own on.
 */
export const traceparentFor = (request: TrackedRequest): string =>
  `00-${request.view.hexId}-${request.id}-${isSampled() && !request.view.sampledOut && !request.view.done ? "01" : "00"}`;

/** `observe=b1` first, any other vendors' members after, 32 at most. */
export const tracestateWith = (previous?: string | null): string =>
  [
    "observe=b1",
    ...(previous || "")
      .split(",")
      .map((member) => member.trim())
      .filter((member) => member && !member.startsWith("observe=")),
  ]
    .slice(0, 32)
    .join(",");

/**
 * Records a request on the view it started in. `header` is the
 * `traceparent` it went out with - ours, or one already there (OpenTelemetry
 * web), in which case the span is recorded under that trace and span id.
 */
export function endRequest(
  request: TrackedRequest,
  status: number,
  header?: string | null,
): void {
  const view = request.view;
  const endTime = perfNow();

  leaveFlight(view, endTime);

  // The path as requested, ids and all (masked): which order failed is the
  // point of a trail. A view already sent still gets its requests' crumbs.
  if (breadcrumbOptions.fetch !== false) {
    recordBreadcrumb({
      k: "fetch",
      m: `${request.method} ${maskUrl(request.url.pathname)}`,
      sc: status,
      d: round(endTime - request.start),
    });
  }

  emit("request", {
    m: request.method,
    u: request.url,
    sc: status,
    s: request.start,
    e: endTime,
    v: view,
    in: request.input,
  });

  recordSpan(request, status, header, endTime);
}

/**
 * One request fewer in flight for its view. The busy stretch ends with the
 * view's last request in flight, or at the view's own end if that came
 * first; until the view has loaded, the end of its latest request is kept
 * for the route settle.
 */
function leaveFlight(view: View, endTime: number): void {
  if (!--view.inFlight) {
    const busyUntil = Math.min(endTime, view.end ?? endTime);

    view.fm = (view.fm || 0) + Math.max(0, busyUntil - view.busySince!);
  }

  if (view.ld == null) {
    view.lastRequestEnd = Math.max(view.lastRequestEnd || 0, endTime);
  }
}

/**
 * The request as a span of its view: up to 50 a view, apart from the
 * add-ons' spans, and none for a view already sent or a name the
 * application ignores.
 */
function recordSpan(
  request: TrackedRequest,
  status: number,
  header: string | null | undefined,
  endTime: number,
): void {
  const view = request.view;
  const path = foldPath(request.url.pathname);
  const name = `${request.method} ${path}`.slice(0, 200);
  const requestSpans = view.t.filter((existing) => !existing.k).length;

  if (
    view.done ||
    requestSpans >= MAX_REQUEST_SPANS ||
    matches(config.ignoreSpans, name)
  ) {
    return;
  }

  const sent = header ? TRACEPARENT.exec(header) : null;

  const span: WireSpan = {
    n: name,
    s: sent ? sent[2] : request.id,
    so: round(request.start - view.start),
    d: round(endTime - request.start),
    sc: status,
    m: request.method,
    h: request.url.host,
    p: header ? 1 : 0,
  };

  if (sent && sent[1] !== view.hexId) span.tr = sent[1];
  if (request.input) span.ui = request.input.m;

  view.t.push(span);
}
