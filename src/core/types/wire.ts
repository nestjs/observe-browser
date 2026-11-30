import type { StackFrame } from "../errors/stack";
import type {
  BreadcrumbLevel,
  ObserveNavigation,
  SpanTagValue,
} from "./options";

// --- the wire ----------------------------------------------------------------
//
// The same data as it travels: short keys, so a beacon stays small. Internal
// to the SDK and its add-ons; hooks/readable.ts maps each key to the name above.

/** A breadcrumb while `beforeBreadcrumb` is asked about it: the wire's fields, no offset yet. */
export interface BreadcrumbHint {
  k: WireBreadcrumb["k"];
  m: string;
  sc?: number;
  d?: number;
  lv?: BreadcrumbLevel;
}

/**
 * A span of the view: a fetch or XHR, or an add-on's click or long frame
 * (`k`), which carries only `n`, `s`, `so`, `d`, `k` and `p: 0`.
 */
export interface WireSpan {
  n: string;
  s: string;
  so: number;
  d: number;
  sc?: number;
  m?: string;
  h?: string;
  p: 0 | 1;
  tr?: string;
  /**
   * The element of the click or key press that started the request: one at
   * most a second before it, in the same view, named as click breadcrumbs
   * name elements. Never with click breadcrumbs off.
   */
  ui?: string;
  /** An add-on's span: a click or key press (`clickSpans`), a long animation frame (`longFrames`). */
  k?: "click" | "lf";
}

/**
 * A custom span as it goes on the wire, in the beacon's own `spans`. It
 * names the view it started in, and carries that view's route and its own
 * start time: the view may have gone out in an earlier beacon.
 */
export interface WireCustomSpan {
  vid: string;
  s: string;
  /** The parent span's id. */
  pa?: string;
  /** ≤ 200 characters, never folded. */
  n: string;
  /** ≤ 64 characters. */
  op?: string;
  /** The start, on the corrected clock. */
  at: string;
  /** The view's route when the span started. */
  rt: string;
  /** Start, ms after the view's, and duration. */
  so: number;
  d: number;
  /** Failed, and the class of the error that failed it. */
  f?: 1;
  fc?: string;
  /** ≤ 10: keys ≤ 64 characters, strings ≤ 128. */
  tg?: Record<string, SpanTagValue>;
}

/** A page load that had an unhandled error: its load view's id and start. */
export interface WireCrash {
  lid: string;
  at: string;
}

/**
 * Which element, script or resource made a vital what it was. URLs are a
 * path for this origin, origin + path for another, no query. Ms are rounded.
 */
export interface WireAttribution {
  inp?: {
    /** The element interacted with. */
    el?: string;
    it?: "pointer" | "keyboard";
    /** Input delay, processing duration, presentation delay. */
    id: number;
    pd: number;
    pr: number;
    /** The longest script in the interaction (Long Animation Frames, Chromium). */
    sc?: { u?: string; f?: string; d: number };
  };
  lcp?: {
    el?: string;
    /** The resource, when the element is an image or video. */
    u?: string;
    /** TTFB, resource load delay, resource load duration, element render delay. */
    ttfb: number;
    rld: number;
    rlt: number;
    erd: number;
  };
  /** The largest shift's element. */
  cls?: { el: string };
}

/** A resource the view loaded. */
export interface WireAsset {
  /** URL: path for this origin, origin + path for another, no query. */
  n: string;
  k: "script" | "css" | "img" | "font" | "media" | "other";
  /** Start, ms after the view's, and duration to the response's end. */
  so: number;
  d: number;
  /** Transfer bytes, when the browser exposes them. */
  sz?: number;
  /** Render-blocking. */
  rb?: 1;
}

export interface WireView {
  id: string;
  rt: string;
  url: string;
  nav: ObserveNavigation;
  at: string;
  vit?: {
    lcp?: number;
    inp?: number;
    cls?: number;
    fcp?: number;
    ttfb?: number;
  };
  ld?: number;
  fm?: number;
  t?: WireSpan[];
  /**
   * Errors captured during the view and queued to send (after `beforeSend`),
   * omitted when 0. They travel in their own beacons, often before the view.
   */
  ec?: number;
  va?: WireAttribution;
  a?: WireAsset[];
}

/** Something that happened before an error. */
export interface WireBreadcrumb {
  k: "click" | "nav" | "fetch" | "console" | "custom";
  /** Ms before the error. */
  o: number;
  /** ≤ 200 characters, URLs masked. */
  m: string;
  /** A fetch/XHR's status and duration. */
  sc?: number;
  d?: number;
  /** A console or custom entry's level. */
  lv?: BreadcrumbLevel;
}

/** One link of an error's `cause` chain. */
export interface WireCause {
  /** ≤ 128 characters. */
  cls: string;
  /** ≤ 512 characters, URLs masked. */
  msg: string;
  /** ≤ 2,048 characters, URLs masked. */
  st?: string;
  /** ≤ 10. */
  fr?: StackFrame[];
}

export interface WireError {
  vid?: string;
  cls: string;
  msg: string;
  st?: string;
  fr?: StackFrame[];
  h: boolean;
  at: string;
  rt?: string;
  tg?: Record<string, string>;
  bc?: WireBreadcrumb[];
  /** The `cause` chain, nearest first, ≤ 3 deep. */
  cz?: WireCause[];
  /** The page's URL when it happened, masked as a view's is. */
  url?: string;
  /** `document.referrer`: a path for this origin, origin + path for another, no query. */
  ref?: string;
  /** The error's own primitive fields (`errorData()` add-on), ≤ 10. */
  ex?: Record<string, SpanTagValue>;
}
