import { createElement, type ReactElement, useEffect } from "react";
// Fully specified: `next` has no exports map, so Node's ESM resolver needs
// the file name, and Next's own bundler aliases `navigation.js` either way.
import { useRouter as usePagesRouter } from "next/compat/router.js";
import { useParams, usePathname } from "next/navigation.js";
import { observe, type ObserveOptions } from "@nestjs/observe-browser";

/**
 * Starts the SDK from `instrumentation-client.ts`, which Next runs before
 * the app hydrates - early enough to see the page load and its first
 * requests:
 *
 * ```ts
 * // instrumentation-client.ts
 * import { initObserve } from "@nestjs/observe-browser/next";
 * initObserve({ publicKey: process.env.NEXT_PUBLIC_OBSERVE_KEY! });
 * ```
 */
export function initObserve(options: ObserveOptions): void {
  observe.init(options);
}

type Params = Record<string, string | string[] | undefined> | null | undefined;

const decode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/**
 * An App Router route template, from the path's segments and the matched
 * params: each param's value becomes its name, `/orders/8812` with
 * `{ id: "8812" }` → `/orders/:id`; a catch-all's run of segments becomes
 * `:slug*`. Deepest param first, matched from the end, so a value that also
 * appears earlier in the path (`/new/users/new`) is taken where it belongs.
 */
export function appRouteTemplate(pathname: string, params: Params): string {
  const segments = pathname.split("/");
  const decoded = segments.map(decode);

  for (const [name, value] of Object.entries(params || {}).reverse()) {
    const values = Array.isArray(value) ? value : value == null ? [] : [value];

    if (!values.length) continue;

    for (let i = segments.length - values.length; i > 0; i--) {
      if (
        values.every(
          (v, j) => decoded[i + j] === v && !segments[i + j].startsWith(":"),
        )
      ) {
        const label = Array.isArray(value) ? `:${name}*` : `:${name}`;

        segments.splice(i, values.length, label);
        decoded.splice(i, values.length, label);

        break;
      }
    }
  }

  return segments.join("/") || "/";
}

/** A Pages Router template: `/orders/[id]` → `/orders/:id`, `[...slug]` → `:slug*`. */
export function pagesRouteTemplate(pathname: string): string {
  return (
    pathname
      .replace(/\[\[?\.\.\.([^\]]+)\]\]?/g, ":$1*")
      .replace(/\[([^\]]+)\]/g, ":$1") || "/"
  );
}

/**
 * Names each view by its Next route template. Render it once, in
 * `app/layout.tsx` (App Router) or `pages/_app.tsx` (Pages Router):
 *
 * ```tsx
 * <body><ObserveRoutes />{children}</body>
 * ```
 *
 * In the App Router the template comes from the path and `useParams()`; in
 * the Pages Router from `router.pathname` on each `routeChangeComplete`.
 */
export function ObserveRoutes(): ReactElement | null {
  // Nothing on the server: there, under `cacheComponents`, both hooks suspend
  // the layout on a route with unknown params, and `next build` fails. Not a
  // `Suspense` boundary: React hydrates one after the rest of the page, so
  // the first errors would miss the route's name.
  return typeof window == "undefined" ? null : createElement(RouteNames);
}

function RouteNames(): null {
  const pages = usePagesRouter();
  const pathname = usePathname();
  const params = useParams();

  useEffect(() => {
    if (!pages && pathname)
      observe.setRoute(appRouteTemplate(pathname, params));
  }, [pages, pathname, params]);

  useEffect(() => {
    if (!pages) return;

    const name = () => observe.setRoute(pagesRouteTemplate(pages.pathname));

    if (pages.isReady) name();
    pages.events.on("routeChangeComplete", name);

    return () => pages.events.off("routeChangeComplete", name);
  }, [pages]);

  return null;
}

/**
 * Reports the error an `error.tsx` or `global-error.tsx` boundary received,
 * once per error, as unhandled; a server error's `digest` goes in a tag.
 */
export function useObserveError(
  error: (Error & { digest?: string }) | null | undefined,
): void {
  useEffect(() => {
    if (error) {
      observe.captureError(error, {
        handled: false,
        tags: error.digest ? { digest: error.digest } : undefined,
      });
    }
  }, [error]);
}

export { observe };
export type { ObserveOptions };
