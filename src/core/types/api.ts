import type {
  Breadcrumb,
  CaptureErrorOptions,
  ObserveOptions,
  SpanTagValue,
} from "./options";

/** What a custom span is started with. */
export interface SpanOptions {
  /** A kind of operation, ≤ 64 characters: `ui.render`, `cart`. */
  op?: string;
  /** ≤ 10, as `setTag` takes them. */
  tags?: Record<string, SpanTagValue>;
  /** The span this one is part of. Spans nest only this way: a browser cannot follow async work. */
  parent?: ObserveSpan;
}

/** A custom span while it runs. Sent once ended; a span never ended is never sent. */
export interface ObserveSpan {
  /** Its span id: 16 hex digits, minted when it starts. */
  readonly id: string;
  /** A tag, ≤ 10 a span: keys ≤ 64 characters, strings cut to 128. */
  setTag(key: string, value: SpanTagValue): ObserveSpan;
  addTags(tags: Record<string, SpanTagValue>): ObserveSpan;
  /** Marks it failed, with the class of `error` if it is one. */
  fail(error?: unknown): ObserveSpan;
  /** Ends it; ending it again does nothing. */
  end(): void;
}

export interface Observe {
  /**
   * Starts the SDK: the page's first view, Web Vitals, fetch/XHR spans and
   * errors. Once a page - a second call is ignored - and safe on a server,
   * where it does nothing. It never throws.
   */
  init(options: ObserveOptions): void;
  /** The signed-in user's id, sent with every beacon from now on, ≤ 128 characters; `null` clears it. */
  setUser(user: { id: string | number } | null): void;
  /**
   * Reports an error the application caught (`handled: false` for one it did
   * not). The same error object is reported once, however many handlers see
   * it. A page records at most 100 errors an hour, and 5 of the same class
   * and message a view. Up to 10 captured before `init` are kept, and
   * reported when it runs.
   */
  captureError(error: unknown, options?: CaptureErrorOptions): void;
  /**
   * Names the current view by its route template, `/orders/:id`, ≤ 200
   * characters. The framework adapters call it; without one, views are named
   * by the URL's path with ids folded.
   */
  setRoute(route: string): void;
  /**
   * Times `fn` as a custom span, which it receives; a throw or a rejection
   * marks the span failed with the error's class, and still reaches the
   * caller. Returns what `fn` returns.
   */
  span<T>(name: string, fn: (span: ObserveSpan) => T, options?: SpanOptions): T;
  /**
   * Starts a custom span, sent once `end()` is called. A view takes at most
   * 100, a page 1,000 an hour.
   */
  startSpan(name: string, options?: SpanOptions): ObserveSpan;
  /** A `custom` breadcrumb, sent with the errors that follow it. */
  addBreadcrumb(breadcrumb: Breadcrumb): void;
  /**
   * The current view's trace id as Observe shows it - a UUID, or the trace
   * id of the OpenTelemetry span the view started in - or `undefined` before
   * `init`. A request's `traceparent` carries the same id as 32 hex digits,
   * without the dashes.
   */
  currentTraceId(): string | undefined;
  /**
   * The user's answer when `init` was given `consent: "pending"`: `true`
   * sends what was held and stores the session; `false` drops it, and
   * nothing more is recorded or propagated.
   */
  consent(granted: boolean): void;
  /**
   * Sends what is ready now - every closed view, queued errors and custom
   * spans - and resolves once that is done, after any send already under
   * way. The open view goes when it closes or the page is hidden. A send
   * gets 15 seconds, so this always settles; it never rejects.
   */
  flush(): Promise<void>;
  /**
   * Stops the SDK: sends what it holds as it would when the page is left,
   * then restores `fetch`, `XMLHttpRequest`, `history` and `console` and
   * removes its listeners and timers. `init` can start it again; what is
   * captured in between is not kept for it.
   */
  close(): void;
}
