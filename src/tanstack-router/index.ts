import { useEffect } from "react";
import { observe, type ObserveOptions } from "@nestjs/observe-browser";
import { pathTemplate, routeIdTemplate, samePath } from "./template";

/** The slice of a TanStack Router (`createRouter`, v1) read here. */
export interface TanStackRouterLike {
  state: {
    location: { pathname: string };
    matches: readonly {
      routeId: string;
      pathname: string;
      fullPath?: string;
    }[];
  };
  routesById?: Record<string, { fullPath?: string } | undefined>;
  subscribe(
    event: "onLoad" | "onResolved" | "onRendered",
    fn: () => void,
  ): () => void;
}

/**
 * Names each view by the template of the deepest route it matched, from
 * that match's `fullPath` (or its route id): `/orders/$orderId` is
 * `/orders/:orderId`, a splat `$` is `:_splat*`. For TanStack Router and
 * TanStack Start, in the router's factory:
 *
 * ```ts
 * const router = withObserveRouter(
 *   createRouter({ routeTree, defaultOnCatch: observeOnCatch, defaultErrorComponent: ErrorPage }),
 * );
 * ```
 *
 * The view is named once its matches have loaded, before they render
 * (`onLoad`), again when the navigation resolves (`onResolved`), and when a
 * server-rendered page has hydrated (`onRendered`, which Start's first view
 * gets instead). A URL no route matches keeps the folded path. Returns the
 * router it was given. On the server it does nothing: the SDK only starts in
 * the browser.
 */
export function withObserveRouter<R extends TanStackRouterLike>(router: R): R {
  const name = (): void => {
    const { location, matches } = router.state;
    const match = matches[matches.length - 1];

    if (!match || !samePath(match.pathname, location.pathname)) return;

    const fullPath =
      match.fullPath ?? router.routesById?.[match.routeId]?.fullPath;

    observe.setRoute(
      fullPath != null
        ? pathTemplate(fullPath)
        : routeIdTemplate(match.routeId),
    );
  };

  name();
  router.subscribe("onLoad", name);
  router.subscribe("onResolved", name);
  router.subscribe("onRendered", name);

  return router;
}

/** TanStack Router's own throws, for a not-found page or a redirect: not errors. */
const control = (value: any): boolean =>
  value?.isNotFound === true ||
  value?.isRedirect === true ||
  (typeof Response == "function" && value instanceof Response);

/**
 * For `createRouter({ defaultOnCatch: observeOnCatch })`, or a route's
 * `onCatch`: reports what a route's error boundary caught - a render error,
 * or a loader's - as unhandled. TanStack Router calls it only for routes
 * with an error component: set `defaultErrorComponent` (or call
 * `useObserveError` in your own error component instead).
 */
export function observeOnCatch(error: unknown): void {
  if (error != null && !control(error))
    observe.captureError(error, { handled: false });
}

/**
 * Reports the error an error component shows, once, as unhandled - for
 * `errorComponent` / `defaultErrorComponent`:
 *
 * ```tsx
 * function ErrorPage({ error }: ErrorComponentProps) {
 *   useObserveError(error);
 *   …
 * }
 * ```
 */
export function useObserveError(error: unknown): void {
  useEffect(() => observeOnCatch(error), [error]);
}

export { observe };
export type { ObserveOptions };
