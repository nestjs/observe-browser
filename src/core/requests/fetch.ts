import { patch } from "../undo";
import { isUuidv7Hex } from "../util/ids";
import { outsideZone } from "../util/zone";
import {
  beginRequest,
  endRequest,
  TRACEPARENT,
  traceparentFor,
  tracestateWith,
  type TrackedRequest,
} from "./requests";

/** The page's own `fetch`, as it was before the SDK wrapped it: what beacons are sent with. */
export let nativeFetch: typeof fetch;

/**
 * A call as the wrapper sees it before it goes out: the request as it is
 * followed, if it is; the headers to send it with, when the SDK adds any;
 * and the `traceparent` it carried already.
 */
type Outgoing = [
  request: TrackedRequest | undefined,
  headers: Headers | undefined,
  prior: string | null,
];

export function instrumentFetch(): void {
  nativeFetch = fetch;

  patch(
    window,
    "fetch",
    (original) =>
      function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        const [request, headers, prior] = prepare(input, init);
        const options = headers ? { ...init, headers } : init;
        const promise = original.call(this, input, options);

        if (request) {
          const header = headers ? traceparentSent(options, prior) : prior;

          // The SDK's own continuation, outside Angular's zone.
          outsideZone(() =>
            Promise.resolve(promise).then(
              (response) => endRequest(request, response.status, header),
              () => endRequest(request, 0, header),
            ),
          );
        }

        return promise;
      } as typeof fetch,
  );
}

/** Starts following a call, and works out its trace headers. Whatever fails here, the call goes out as the page made it. */
function prepare(input: RequestInfo | URL, init?: RequestInit): Outgoing {
  let request: TrackedRequest | undefined;

  try {
    const asRequest = input instanceof Request ? input : undefined;

    request = beginRequest(
      init?.method || asRequest?.method || "GET",
      asRequest ? asRequest.url : String(input),
    );

    if (!request) return [undefined, undefined, null];

    const merged = new Headers(init?.headers || asRequest?.headers);
    const prior = merged.get("traceparent");

    return [request, withTraceHeaders(request, merged, prior), prior];
  } catch {
    if (request) request.view.inFlight--;

    return [undefined, undefined, null];
  }
}

/**
 * The headers with the SDK's own added, or nothing when it adds none. A
 * request to a target gets a `traceparent`; one that already carries one
 * keeps it, and gets the marker only if its id is a UUIDv7 the agent would
 * adopt. Nothing else is touched: a header on a non-target cross-origin
 * call would break its CORS.
 */
function withTraceHeaders(
  request: TrackedRequest,
  headers: Headers,
  prior: string | null,
): Headers | undefined {
  const kept = prior && TRACEPARENT.exec(prior);
  const adoptable = !!kept && isUuidv7Hex(kept[1]);

  if (!request.propagate || (prior && !adoptable)) return;
  if (!prior) headers.set("traceparent", traceparentFor(request));

  if (isUuidv7Hex(kept ? kept[1] : request.view.hexId)) {
    headers.set("tracestate", tracestateWith(headers.get("tracestate")));
  }

  return headers;
}

/**
 * The `traceparent` a call went out with, read back after it was made: an
 * OpenTelemetry fetch instrumentation wrapped inside this one replaces the
 * options' headers with its own, and the request went out with those.
 */
function traceparentSent(
  options: RequestInit | undefined,
  prior: string | null,
): string | null {
  try {
    return new Headers(options!.headers).get("traceparent");
  } catch {
    // Whatever it put there, ours were sent.
    return prior;
  }
}
