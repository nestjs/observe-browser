import type { WireError, WireSpan } from "./wire";

/**
 * What the core lets an add-on see and do (`@nestjs/observe-browser/addons`).
 * Internal: shaped for the add-ons this package ships, in the wire's own
 * terms, and may change with it.
 */
export interface ObserveHub {
  /** Calls `fn` for each event of a kind: see `HubEvents`. */
  on<K extends keyof HubEvents>(kind: K, fn: HubEvents[K]): void;
  /**
   * Adds a span to the view running at `at` (performance timeline) unless
   * that view was sent or left out, the name is ignored, or the view has
   * `max` of that kind already. Returns it, so its `d` can still grow.
   */
  span(
    at: number,
    n: string,
    d: number,
    k: NonNullable<WireSpan["k"]>,
    max: number,
  ): WireSpan | undefined;
  /** Queues a handled error with no stack, as `captureError` would one, in the view a request started in. */
  error(
    cls: string,
    msg: string,
    tags: Record<string, string>,
    view?: unknown,
  ): void;
}

export interface HubEvents {
  /** A fetch or XHR ended: status 0 when no response came. `in` is the click or key press that started it. */
  request: (r: {
    m: string;
    u: URL;
    sc: number;
    s: number;
    e: number;
    v: unknown;
    in?: HubInput;
  }) => void;
  /** A click or key press, named as click breadcrumbs name elements (only while those are on). */
  input: (i: HubInput) => void;
  /** An error about to be queued, before `beforeSend`: the value thrown, and what goes on the wire. */
  error: (value: unknown, e: WireError) => void;
}

export interface HubInput {
  /** The element. */
  m: string;
  /** When, on the performance timeline. */
  t: number;
  /** The view it happened in. */
  v: unknown;
}

/** An add-on: `init({ integrations: [failedRequests()] })`. */
export interface ObserveIntegration {
  /** What it is; `init` takes one of each name. */
  name: string;
  setup(hub: ObserveHub): void;
}
