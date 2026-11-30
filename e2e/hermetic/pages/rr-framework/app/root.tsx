/**
 * React Router framework mode (the former Remix), as an app wires the SDK:
 * `ObserveRoutes` first in the `Layout`, which wraps the routes and the
 * `ErrorBoundary` alike, and `useObserveRouteError` in the root
 * `ErrorBoundary`, which a route module's failing `clientLoader` lands in.
 * `:orderId` is a number a path fold would call `:id`; `files/*` a splat.
 */
import { ObserveRoutes, useObserveRouteError } from "@nestjs/observe-browser/react-router";
import { useEffect, type ReactNode } from "react";
import { Link, Links, Meta, Outlet, Scripts, ScrollRestoration, useRouteError } from "react-router";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>observe-browser hermetic e2e: rr-framework</title>
        <Meta />
        <Links />
      </head>
      <body>
        <ObserveRoutes />
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  useEffect(() => {
    (window as any).__e2eSettled = true;
  }, []);
  return (
    <main>
      <nav>
        <Link id="to-home" to="/">
          Home
        </Link>{" "}
        <Link id="to-order" className="nav-link" to="/orders/8812">
          Order
        </Link>{" "}
        <Link id="to-file" className="nav-link" to="/files/2026/q3/report.pdf">
          File
        </Link>{" "}
        <Link id="to-broken" className="nav-link" to="/broken/loader">
          Broken
        </Link>
      </nav>
      <Outlet />
    </main>
  );
}

export function ErrorBoundary() {
  useObserveRouteError();
  const error = useRouteError() as Error | undefined;
  return <p id="route-error">Something went wrong: {error?.message}</p>;
}

export function HydrateFallback() {
  return <p id="loading">Loading</p>;
}
