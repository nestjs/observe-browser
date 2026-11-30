import type {
  BreadcrumbLevel,
  ObserveNavigation,
  SpanTagValue,
} from "./options";

// --- what the hooks see ------------------------------------------------------
//
// `beforeSend`, `beforeSendSpan` and `beforeBreadcrumb` are handed these, and
// what they return is what is sent. Durations and offsets are milliseconds.

/** A stack frame of an error or one of its causes. */
export interface ObserveFrameData {
  /** `?` when anonymous. */
  function: string;
  /** The script's URL, credentials in its query masked. */
  url: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
  /** The debug id the script registered (`observe-browser sourcemaps inject`), when it did. */
  debugId?: string;
}

/**
 * A breadcrumb: as `beforeBreadcrumb` sees one being recorded, and as an
 * error carries it (then with `msAgo`).
 */
export interface ObserveBreadcrumbData {
  type: "click" | "nav" | "fetch" | "console" | "custom";
  /** ≤ 200 characters, URLs masked. */
  message: string;
  /** How long before the error it happened. On an error's breadcrumbs only. */
  msAgo?: number;
  /** A fetch/XHR's status and duration. */
  status?: number;
  duration?: number;
  /** A console or custom entry's level. */
  level?: BreadcrumbLevel;
}

/** One link of an error's `cause` chain. */
export interface ObserveCauseData {
  /** The cause's class, ≤ 128 characters. */
  name: string;
  /** ≤ 512 characters, URLs masked. */
  message: string;
  /** ≤ 2,048 characters, URLs masked. */
  stack?: string;
  /** ≤ 10. */
  frames?: ObserveFrameData[];
}

/** An error, as `beforeSend` sees it. */
export interface ObserveErrorData {
  /** The view it happened in. */
  viewId?: string;
  /** The error's class: `TypeError`. */
  name: string;
  message: string;
  stack?: string;
  frames?: ObserveFrameData[];
  /** Whether the application handled it. */
  handled: boolean;
  /** When, ISO 8601. */
  timestamp: string;
  /** The view's route. */
  route?: string;
  tags?: Record<string, string>;
  /** What happened before it, oldest first. */
  breadcrumbs?: ObserveBreadcrumbData[];
  /** The `cause` chain, nearest first, ≤ 3 deep. */
  causes?: ObserveCauseData[];
  /** The page's URL when it happened: a path, credentials in its query masked. */
  url?: string;
  /** `document.referrer`: a path for this origin, origin + path for another, no query. */
  referrer?: string;
  /** The error's own primitive fields (the `errorData()` add-on), ≤ 10. */
  extra?: Record<string, SpanTagValue>;
}

/** A request of a view (fetch or XHR), or an add-on's span of it (`kind`). */
export interface ObserveRequestData {
  /** `GET /api/orders/:id`, or the element or script an add-on's span names. */
  name: string;
  spanId: string;
  /** After the view's start. */
  startOffset: number;
  duration: number;
  /** The response's status, 0 when none came. */
  status?: number;
  method?: string;
  host?: string;
  /** 1 when the request carried `traceparent`. */
  propagated: 0 | 1;
  /** The trace it went out under, when not the view's own (an OpenTelemetry span's). */
  traceId?: string;
  /** The element of the click or key press that started it. */
  element?: string;
  /** An add-on's span: a click or key press (`clickSpans`), a long animation frame (`longFrames`). */
  kind?: "click" | "lf";
}

/** A resource the view loaded. */
export interface ObserveAssetData {
  /** A path for this origin, origin + path for another, no query. */
  url: string;
  kind: "script" | "css" | "img" | "font" | "media" | "other";
  /** After the view's start. */
  startOffset: number;
  /** To the end of the response. */
  duration: number;
  /** Transfer bytes, when the browser exposes them. */
  size?: number;
  /** 1 when it blocked rendering. */
  renderBlocking?: 1;
}

/** Which element, script or resource made a Web Vital what it was. */
export interface ObserveAttributionData {
  inp?: {
    /** The element interacted with. */
    element?: string;
    interactionType?: "pointer" | "keyboard";
    inputDelay: number;
    processingDuration: number;
    presentationDelay: number;
    /** The longest script in the interaction (Long Animation Frames, Chromium). */
    script?: { url?: string; function?: string; duration: number };
  };
  lcp?: {
    element?: string;
    /** The resource, when the element is an image or video. */
    url?: string;
    timeToFirstByte: number;
    resourceLoadDelay: number;
    resourceLoadDuration: number;
    elementRenderDelay: number;
  };
  /** The largest shift's element. */
  cls?: { element: string };
}

/** A view, as `beforeSend` sees it: a page load, a route change, or a return to the page. */
export interface ObserveViewData {
  /** Its id, which is also its trace id. */
  id: string;
  /** The route template an adapter set, or the URL's path with ids folded. */
  route: string;
  /** The page's URL: a path, credentials in its query masked. */
  url: string;
  navigation: ObserveNavigation;
  /** When it started, ISO 8601. */
  startedAt: string;
  vitals?: {
    lcp?: number;
    inp?: number;
    cls?: number;
    fcp?: number;
    ttfb?: number;
  };
  /** How long it took to load: to the load event, or for a route change to its requests settling. */
  loadTime?: number;
  /** How long it had a request in flight. */
  requestTime?: number;
  requests?: ObserveRequestData[];
  /** Errors captured during it and sent; they travel apart from it. */
  errorCount?: number;
  attribution?: ObserveAttributionData;
  assets?: ObserveAssetData[];
}

/** A custom span (`observe.span()`, `observe.startSpan()`), as `beforeSendSpan` sees it. */
export interface ObserveSpanData {
  /** The view it started in. */
  viewId: string;
  spanId: string;
  parentId?: string;
  /** ≤ 200 characters. */
  name: string;
  /** ≤ 64 characters. */
  op?: string;
  /** When it started, ISO 8601. */
  startedAt: string;
  /** The view's route when it started. */
  route: string;
  /** After the view's start. */
  startOffset: number;
  duration: number;
  /** 1 when it failed, and the class of the error that failed it. */
  failed?: 1;
  errorName?: string;
  /** ≤ 10: keys ≤ 64 characters, strings ≤ 128. */
  tags?: Record<string, SpanTagValue>;
}

export type ObserveEvent =
  | { type: "view"; view: ObserveViewData }
  | { type: "error"; error: ObserveErrorData };
