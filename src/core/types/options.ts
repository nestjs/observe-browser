import type {
  ObserveBreadcrumbData,
  ObserveEvent,
  ObserveSpanData,
} from "./events";
import type { ObserveIntegration } from "./hub";

export interface ObserveOptions {
  /** The browser app's public key, `pk_…`. Safe to ship in a bundle. */
  publicKey: string;
  /** `false`: `init()` does nothing, and nothing is patched or sent. Default `true`. */
  enabled?: boolean;
  /**
   * Where beacons go; `https://observe-api.nestjs.com` by default. Point it
   * at a first-party proxy to get past ad blockers.
   */
  endpoint?: string;
  /** The build this page runs, ≤ 64 characters; matches uploaded source maps. */
  release?: string;
  /** `production`, `staging`, …, ≤ 32 characters. */
  environment?: string;
  /**
   * Share of sessions recorded, 0 to 1 (default 1). Decided once per
   * session; an unsampled session sends nothing, views or errors. The API
   * may lower it for the session, never raise it. A value that is not a
   * number counts as 1, with a warning.
   */
  sampleRate?: number;
  /** Share of errors kept within a recorded session, 0 to 1 (default 1). */
  errorSampleRate?: number;
  /**
   * Share of views recorded within a recorded session, 0 to 1 (default 1),
   * or a function of the view that returns it. Decided once per view, when
   * it starts. A view left out sends nothing, and neither do the spans
   * started in it, or a crash entry for it; its errors still go, and its
   * requests carry the unsampled `00` flags.
   *
   * The function runs before a framework adapter has named the view, so its
   * `route` is the URL's path with ids folded (`/orders/:id`), base path
   * included - not the adapter's route template the view is sent with.
   */
  viewSampleRate?:
    | number
    | ((view: {
        route: string;
        url: string;
        navigation: ObserveNavigation;
      }) => number);
  /**
   * Requests to other origins that get `traceparent` and `tracestate`, on
   * top of the page's own origin, which always does: a string matches as a
   * substring of the absolute URL, a RegExp is tested against it. List the
   * origin of an API the page calls on another origin, e.g.
   * `["https://api.example.com"]`; that API must allow both headers in its
   * CORS `allowedHeaders`, if it sets any. An empty list sends them nowhere,
   * the page's own origin included.
   */
  tracePropagationTargets?: (string | RegExp)[];
  /**
   * `"auto"` (default): a view that starts inside an active OpenTelemetry
   * span takes its trace id. `"off"`: never. Either way an existing
   * `traceparent` on a request is kept, never overwritten.
   */
  openTelemetry?: "auto" | "off";
  /**
   * `"pending"` holds everything in memory and lets nothing leave the page -
   * no beacon, no stored session, no trace header on a request - until
   * `observe.consent(true)`; `observe.consent(false)` drops it. Default
   * `"granted"`.
   */
  consent?: "granted" | "pending";
  /**
   * A view is sent once, when it ends or its tab is hidden. With this on
   * (the default), what a page does after the user comes back to a tab whose
   * view was already sent - a request, a click, an error, a span - starts a
   * new view of the same route, `navigation: "back"`, so it is recorded.
   * One view a return at most, and none for a return with nothing after it;
   * but a page that refetches when its tab regains focus starts one every
   * time. `false`: no such view. Requests of the view that was sent are then
   * not recorded, and go out flagged unsampled; errors and custom spans
   * still go.
   */
  viewOnReturn?: boolean;
  /**
   * Last look at each view and error before it is queued: return it (changed
   * or not) to send it, `null` to drop it. What it returns is what is sent.
   */
  beforeSend?: (event: ObserveEvent) => ObserveEvent | null | undefined;
  /** Last look at each custom span once it ends, before it is queued; `null` drops it. */
  beforeSendSpan?: (
    span: ObserveSpanData,
  ) => ObserveSpanData | null | undefined;
  /**
   * A look at each breadcrumb as it is recorded: return it (changed or not)
   * to keep it, `null` to drop it. A navigation's message is its two routes
   * as known then; left unchanged, it is named when an error takes it, by
   * the route templates an adapter set after the change.
   */
  beforeBreadcrumb?: (
    breadcrumb: ObserveBreadcrumbData,
  ) => ObserveBreadcrumbData | null | undefined;
  /** Errors to drop: matched against `"Class: message"` and the message. */
  ignoreErrors?: (string | RegExp)[];
  /**
   * Scripts whose errors are kept: with it set, an error whose top frame is
   * in a script matching none of them is dropped (an error with no frames is
   * kept). `ignoreUrls` still applies.
   */
  allowUrls?: (string | RegExp)[];
  /** Spans to drop, by name: fetch and XHR spans, custom spans and the add-ons'. */
  ignoreSpans?: (string | RegExp)[];
  /**
   * URLs to leave alone: requests to them get no span, breadcrumb or asset
   * timing, and errors whose top frame is in a script from them are dropped
   * (extensions, third parties).
   */
  ignoreUrls?: (string | RegExp)[];
  /**
   * What the user and the page did before an error, sent with it (at most
   * 30, oldest first): clicks, navigations, fetch/XHR completions, console
   * warnings and errors, and `observe.addBreadcrumb()`. `false` turns them
   * off. Elements are named by tag, id, classes and test attributes, never
   * by their text or value.
   */
  breadcrumbs?: false | BreadcrumbOptions;
  /**
   * Which element, script or resource made each Web Vital what it was, from
   * web-vitals' attribution build. Default `true`; `false` sends the values
   * without it. While on, the SDK keeps a passive no-op `pointerdown`
   * listener on `document`: without one anywhere on the page, Chrome does
   * not say which element a click's INP was on.
   */
  attribution?: boolean;
  /**
   * The view's slowest and render-blocking resources - scripts, styles,
   * images, fonts, media - from Resource Timing. `false` turns it off.
   */
  assets?: false | AssetOptions;
  /**
   * Add-ons from `@nestjs/observe-browser/addons`: `failedRequests()`,
   * `clickSpans()`, … One of each name: a second with the same `name` is
   * left out.
   */
  integrations?: ObserveIntegration[];
  /** Log what is queued, sent, dropped and capped to the console. */
  debug?: boolean;
}

/** How a view came to be: a document load or reload, a route change, or a return to the page. */
export type ObserveNavigation = "load" | "push" | "replace" | "back" | "reload";

export type BreadcrumbLevel = "log" | "info" | "warn" | "error";

export interface BreadcrumbOptions {
  /** Console methods recorded; default `["warn", "error"]`, `false` for none. */
  console?: BreadcrumbLevel[] | false;
  /** Clicks, by element descriptor (default `true`). */
  clicks?: boolean;
  /** Route changes, by route template (default `true`). */
  navigation?: boolean;
  /** Fetch/XHR completions: method, path, status and duration (default `true`). */
  fetch?: boolean;
  /** How many are kept, the newest; at most and by default 30. */
  max?: number;
}

export interface AssetOptions {
  /** Resources sent per view; at most and by default 20. */
  max?: number;
  /** Below this many ms a resource is left out unless it blocked rendering (default 50). */
  minDurationMs?: number;
}

/** What `observe.addBreadcrumb()` takes. */
export interface Breadcrumb {
  message: string;
  /** Default `"info"`. */
  level?: BreadcrumbLevel;
}

export interface CaptureErrorOptions {
  /** ≤ 10 tags, values cut to 128 characters. */
  tags?: Record<string, unknown>;
  /**
   * Whether the application handled it (default `true`). Adapters pass
   * `false` for what reached a framework's global error handler.
   */
  handled?: boolean;
}

/** A tag value of a custom span: a string ≤ 128 characters, a number or a boolean. */
export type SpanTagValue = string | number | boolean;
