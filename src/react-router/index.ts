import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useLayoutEffect,
  type Context,
  type ReactElement,
} from "react";
import * as ReactRouter from "react-router";
import {
  createRoutesFromChildren,
  isRouteErrorResponse,
  matchRoutes,
  useLocation,
  useMatches,
  useParams,
  useRouteError,
  useRoutes as useRouterRoutes,
  type Location,
  type RouteObject,
  type RoutesProps,
} from "react-router";
import { observe, type ObserveOptions } from "@nestjs/observe-browser";
import {
  matchesTemplate,
  nestedTemplate,
  pathTemplate,
  samePath,
} from "./template";

// A layout effect names the view in the commit that renders its route,
// before an error boundary below hears of an error thrown there. Layout
// effects never run on the server, where React 18 warns about them.
const useCommitEffect =
  typeof document == "undefined" ? useEffect : useLayoutEffect;

/** Sets the template on the view of each location (`at`, its key) the routes render. */
function useRouteName(template: string | undefined, at: string): void {
  useCommitEffect(() => {
    if (template) observe.setRoute(template);
  }, [template, at]);
}

/** The slice of a data router's state read here: its matches, each with the route it matched. */
interface RouterState {
  matches: readonly { route: { path?: string }; pathname: string }[];
}

/**
 * The data router's own state. React Router has exported its context since
 * 6.4, under an `UNSAFE_` name; where a version does not, `useTemplate`
 * falls back to what `useMatches()` says. Read off the namespace, so a
 * version without it is no failed import.
 */
const RouterStateContext: Context<RouterState | null> =
  (
    ReactRouter as {
      UNSAFE_DataRouterStateContext?: Context<RouterState | null>;
    }
  ).UNSAFE_DataRouterStateContext || createContext<RouterState | null>(null);

/**
 * The route template of the location a data router renders. From the routes
 * it matched, as they were written - `/users/:id?` whether or not the id is
 * there - so a route has one name, the one `./react`'s `withObserveRouter`
 * and this entry's `Routes` give it. Without the router's state, rebuilt
 * from `useMatches()`: params' values put back as their names. Undefined
 * for a URL no route matches to its end.
 */
function useTemplate(): string | undefined {
  const matches = useMatches();
  const { pathname } = useLocation();
  const state = useContext(RouterStateContext);
  const deepest = state?.matches[state.matches.length - 1];

  return deepest && samePath(deepest.pathname, pathname)
    ? pathTemplate(state!.matches)
    : matchesTemplate(matches, pathname);
}

/**
 * Names each view by its route template in framework mode (`HydratedRouter`)
 * and in any data router (`createBrowserRouter` + `RouterProvider`). Render
 * it once, ahead of the routes - in framework mode first in `root.tsx`'s
 * `Layout`, which wraps the `ErrorBoundary` too:
 *
 * ```tsx
 * export function Layout({ children }: { children: React.ReactNode }) {
 *   return <html><head>…</head><body><ObserveRoutes />{children}<Scripts /></body></html>;
 * }
 * ```
 *
 * The template is the matched routes' own paths, as written:
 * `/orders/:orderId`, an optional param `/users/:id?` with or without its
 * value, a splat `:splat*`. A URL no route matches keeps the folded path:
 * give the app a catch-all route (`path="*"`) and every such URL is one
 * route, `/:splat*`. Declarative routers have no matches to read: use this
 * entry's `Routes` there.
 */
export function ObserveRoutes(): null {
  const { key } = useLocation();

  useRouteName(useTemplate(), key);

  return null;
}

/** What a 5xx response is sent as, one object per response: the core reports each object once. */
const responses = new WeakMap<object, { name: string; message: string }>();

/**
 * Reports the error a route's `ErrorBoundary` (or a data router's
 * `errorElement`) shows, `useRouteError()`, once, as unhandled - after
 * naming the view by its route, as `ObserveRoutes` does:
 *
 * ```tsx
 * // app/root.tsx
 * export function ErrorBoundary() {
 *   useObserveRouteError();
 *   const error = useRouteError();
 *   …
 * }
 * ```
 *
 * A thrown 4xx response (`throw data(null, { status: 404 })`, a URL no route
 * matches) is not reported; a 5xx one is sent as an `ErrorResponse`, by its
 * status and status text.
 */
export function useObserveRouteError(): void {
  const error = useRouteError();
  const template = useTemplate();

  useCommitEffect(() => {
    if (template) observe.setRoute(template);

    let value = error;

    if (isRouteErrorResponse(value)) {
      if (value.status < 500) return;

      let sent = responses.get(value);

      if (!sent)
        responses.set(
          value,
          (sent = {
            name: "ErrorResponse",
            message: `${value.status} ${value.statusText}`.trim(),
          }),
        );

      value = sent;
    }

    if (value != null) observe.captureError(value, { handled: false });
  }, [error, template]);
}

/** A descendant `<Routes>` reads its parent's template here, to name its routes under it. */
const ParentTemplate = createContext<string | undefined>(undefined);

/** Names the view before anything the routes render: it is the first of their siblings. */
function RouteName({ template, at }: { template?: string; at: string }): null {
  useRouteName(template, at);
  return null;
}

/**
 * React Router's `useRoutes`, naming each view by the template of the routes
 * it matched (`/orders/:orderId`, a splat `:splat*`). For declarative
 * routers (`<BrowserRouter>`), v6 and up: import it from here instead of
 * `react-router`. Descendant routes (`useRoutes` under a `path="settings/*"`
 * route) name the view under their parent's template.
 */
export function useRoutes(
  routes: RouteObject[],
  location?: Partial<Location> | string,
): ReactElement | null {
  const element = useRouterRoutes(routes, location);
  const current = useLocation();
  const parent = useContext(ParentTemplate);
  const rest = useParams()["*"];
  const nested = parent !== undefined && rest !== undefined;

  const matches = matchRoutes(
    routes,
    nested ? `/${rest}` : location ?? current,
  );

  const own = matches ? pathTemplate(matches) : undefined;
  const template = own && nested ? nestedTemplate(parent!, own) : own;

  if (!element) return element;

  return createElement(
    ParentTemplate.Provider,
    { value: template ?? parent },
    createElement(RouteName, { template, at: current.key }),
    element,
  );
}

/**
 * React Router's `<Routes>`, naming each view by the template of the routes
 * it matched. For declarative routers (`<BrowserRouter>`), v6 and up:
 *
 * ```tsx
 * import { BrowserRouter, Route } from "react-router";
 * import { Routes } from "@nestjs/observe-browser/react-router";
 *
 * <BrowserRouter>
 *   <Routes>
 *     <Route path="/" element={<Layout />}>
 *       <Route path="orders/:orderId" element={<Order />} />
 *     </Route>
 *   </Routes>
 * </BrowserRouter>
 * ```
 */
export function Routes({
  children,
  location,
}: RoutesProps): ReactElement | null {
  return useRoutes(createRoutesFromChildren(children), location);
}

export { observe };
export type { ObserveOptions };
