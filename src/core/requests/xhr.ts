import { patch } from "../undo";
import { isUuidv7Hex } from "../util/ids";
import { outsideZone } from "../util/zone";
import { otelPropagates } from "./otel";
import {
  beginRequest,
  endRequest,
  TRACEPARENT,
  traceparentFor,
  type TrackedRequest,
} from "./requests";

/** What an XHR was opened with, and the trace headers set on it since. */
interface XhrState {
  method: string;
  url: string;
  traceparent?: string;
  tracestate?: string;
}

type States = WeakMap<XMLHttpRequest, XhrState>;

export function instrumentXhr(): void {
  const states: States = new WeakMap();
  const proto = XMLHttpRequest.prototype;

  patch(
    proto,
    "open",
    (original) =>
      function (this: XMLHttpRequest, method: string, url: string | URL) {
        states.set(this, { method: String(method), url: String(url) });
        return (original as any).apply(this, arguments);
      } as typeof proto.open,
  );

  patch(
    proto,
    "setRequestHeader",
    (original) =>
      function (this: XMLHttpRequest, name: string, value: string) {
        const state = states.get(this);
        const lower = String(name).toLowerCase();

        // A trace header as it is set, the page's own or the SDK's.
        if (state && lower == "traceparent") state.traceparent = value;
        if (state && lower == "tracestate") state.tracestate = value;

        return original.call(this, name, value);
      },
  );

  patch(
    proto,
    "send",
    (original) =>
      function (this: XMLHttpRequest) {
        follow(this, states);
        return (original as any).apply(this, arguments);
      },
  );
}

/** Starts following an XHR as it is sent. Whatever fails here, it is sent as the page made it. */
function follow(xhr: XMLHttpRequest, states: States): void {
  const state = states.get(xhr);
  let request: TrackedRequest | undefined;

  try {
    request = state && beginRequest(state.method, state.url);

    if (state && request) {
      addTraceHeaders(xhr, state, request);
      endWhenDone(xhr, states, state, request);
    }
  } catch {
    if (request) request.view.inFlight--;
  }
}

/**
 * The SDK's trace headers on a request to a target. XHR headers cannot be
 * replaced, only appended to, so with an OpenTelemetry propagator
 * registered its XHR instrumentation is left to write `traceparent` -
 * whichever order the two patched in. A `traceparent` whose id is a UUIDv7
 * the agent would adopt gets the marker beside it.
 */
function addTraceHeaders(
  xhr: XMLHttpRequest,
  state: XhrState,
  request: TrackedRequest,
): void {
  if (request.propagate && !state.traceparent && !otelPropagates()) {
    xhr.setRequestHeader("traceparent", traceparentFor(request));
  }

  const kept = state.traceparent && TRACEPARENT.exec(state.traceparent);

  if (
    request.propagate &&
    kept &&
    isUuidv7Hex(kept[1]) &&
    !state.tracestate?.includes("observe=")
  ) {
    xhr.setRequestHeader("tracestate", "observe=b1");
  }
}

/**
 * Records the request when the XHR is done. DONE fires once per send,
 * before `load` and `loadend`: the request's breadcrumb is in before an
 * error that a library's `onload`/`onloadend` handler throws (axios settles
 * in the latter). Once per request: an instance opened again (reused, or
 * cancelling this one) ends it, as an abort, and starts afresh.
 */
function endWhenDone(
  xhr: XMLHttpRequest,
  states: States,
  state: XhrState,
  request: TrackedRequest,
): void {
  const done = (): void => {
    const reopened = states.get(xhr) !== state;

    if (reopened || xhr.readyState == 4) {
      xhr.removeEventListener("readystatechange", done);
      endRequest(request, reopened ? 0 : xhr.status, state.traceparent);
    }
  };

  outsideZone(() => xhr.addEventListener("readystatechange", done));
}
