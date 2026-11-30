import { Component, type ErrorInfo, type ReactNode } from "react";
import { observe, type ObserveOptions } from "@nestjs/observe-browser";

/** The slice of a React Router data router (`createBrowserRouter`) read here. */
export interface DataRouterLike {
  /** The base path it was created with, if any: no part of a match's `pathname`. */
  basename?: string;
  state: {
    /** Where the router is: with the deepest match's `pathname`, whether the routes matched the whole URL. */
    location?: { pathname: string };
    matches: { route: { path?: string }; pathname?: string }[];
    navigation: { state: string };
  };
  subscribe(fn: (state: DataRouterLike["state"]) => void): () => void;
}

/** A path's segments, decoded: two paths are one if these are, trailing slash or not. */
const segmentsOf = (path: string): string[] =>
  path
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

/**
 * Whether the routes matched the URL to its end. For a URL with no route, a
 * data router's matches stop at the layout it renders its 404 in: naming the
 * view by them would file every unmatched URL under that layout's route -
 * the home page's, for a layout at `/`.
 */
function matchedToTheEnd(
  router: DataRouterLike,
  state: DataRouterLike["state"],
): boolean {
  const deepest = state.matches[state.matches.length - 1];

  if (!deepest) return false;

  // A router that does not say where it is: its matches are taken as they are.
  if (deepest.pathname == null || !state.location) return true;

  const base = segmentsOf(router.basename || "");
  const at = segmentsOf(state.location.pathname);

  const rest = base.every((segment, i) => at[i] === segment)
    ? at.slice(base.length)
    : at;

  return rest.join("/") === segmentsOf(deepest.pathname).join("/");
}

/**
 * The route template of a data router's matches: each matched route's
 * `path` joined under its parent's, so `orders` → `:id` is `/orders/:id`.
 * Index and layout routes have no path and add nothing. A splat (`*`) is
 * `:splat*`, as `./react-router`'s adapters name it.
 */
export function routeTemplateOf(
  matches: DataRouterLike["state"]["matches"],
): string {
  let template = "";

  for (const { route } of matches) {
    const path = route.path;

    if (!path) continue;

    template = path.startsWith("/")
      ? path
      : `${template.replace(/\/$/, "")}/${path}`;
  }

  return (
    template.replace(/\/{2,}/g, "/").replace(/(^|\/)\*$/, "/:splat*") || "/"
  );
}

/**
 * Names each view by the matched route template of a React Router data
 * router, once each navigation has settled:
 *
 * ```ts
 * const router = withObserveRouter(createBrowserRouter(routes));
 * ```
 *
 * Returns the router it was given. A URL no route matches keeps the folded
 * path: give the app a catch-all route (`path: "*"`) and every such URL is
 * one route, `/:splat*`.
 */
export function withObserveRouter<R extends DataRouterLike>(router: R): R {
  const name = (state: DataRouterLike["state"]) => {
    if (state.navigation.state === "idle" && matchedToTheEnd(router, state))
      observe.setRoute(routeTemplateOf(state.matches));
  };

  name(router.state);
  router.subscribe(name);

  return router;
}

export interface ObserveErrorBoundaryProps {
  children?: ReactNode;
  /** Rendered instead of the children after an error. */
  fallback?:
    | ReactNode
    | ((props: { error: unknown; reset: () => void }) => ReactNode);
  /** Tags for the reported error. */
  tags?: Record<string, unknown>;
  onError?: (error: unknown, info: ErrorInfo) => void;
}

/**
 * An error boundary that reports what it catches (as unhandled: the UI
 * under it crashed) and renders `fallback`.
 */
export class ObserveErrorBoundary extends Component<
  ObserveErrorBoundaryProps,
  { failed: boolean; error: unknown }
> {
  override state = { failed: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    observe.captureError(error, { handled: false, tags: this.props.tags });
    this.props.onError?.(error, info);
  }

  reset = (): void => this.setState({ failed: false, error: undefined });

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;

    const { fallback } = this.props;

    return typeof fallback === "function"
      ? fallback({ error: this.state.error, reset: this.reset })
      : fallback ?? null;
  }
}

type RootErrorHandler = (
  error: unknown,
  info: { componentStack?: string; errorBoundary?: unknown },
) => void;

export interface RootErrorHandlers {
  onUncaughtError: RootErrorHandler;
  onCaughtError: RootErrorHandler;
  onRecoverableError: RootErrorHandler;
}

/**
 * React 19 root error handlers that report each error, then do what React
 * does without them (or call yours):
 *
 * ```ts
 * createRoot(container, observeRootErrorHandlers());
 * ```
 *
 * Uncaught errors (no boundary) and errors a boundary caught are reported
 * as unhandled; ones React recovered from as handled. What an
 * `ObserveErrorBoundary` caught is left to it: React tells the root first,
 * and the boundary reports it with its own tags. So is TanStack Router's
 * `notFound()`, which a component throws for the router's own boundary to
 * render a not-found page.
 */
export function observeRootErrorHandlers(
  handlers: Partial<RootErrorHandlers> = {},
): RootErrorHandlers {
  const wrap =
    (
      handled: boolean,
      fallback: RootErrorHandler,
      own?: RootErrorHandler,
    ): RootErrorHandler =>
    (error, info) => {
      if (
        !(info?.errorBoundary instanceof ObserveErrorBoundary) &&
        (error as any)?.isNotFound !== true
      ) {
        observe.captureError(error, { handled });
      }

      (own || fallback)(error, info);
    };

  return {
    onUncaughtError: wrap(
      false,
      (error) => {
        if (typeof reportError === "function") reportError(error);
        else console.error(error);
      },
      handlers.onUncaughtError,
    ),
    onCaughtError: wrap(
      false,
      (error) => console.error(error),
      handlers.onCaughtError,
    ),
    onRecoverableError: wrap(
      true,
      (error) => console.error(error),
      handlers.onRecoverableError,
    ),
  };
}

export { observe };
export type { ObserveOptions };
