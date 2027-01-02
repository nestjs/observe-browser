/**
 * TanStack Router, as an app wires the SDK: `withObserveRouter` around
 * `createRouter`, `observeOnCatch` as its `defaultOnCatch`, and an error
 * component that reports through `useObserveError`, under a basepath. A
 * route whose loader throws lands there; `notFound()` from another loader is
 * no error. `$orderId` is a number a path fold would call `:id`, `files/$` a
 * splat.
 */
import { observe, type ObserveOptions } from "@nestjs/observe-browser";
import { observeRootErrorHandlers } from "@nestjs/observe-browser/react";
import { observeOnCatch, useObserveError, withObserveRouter } from "@nestjs/observe-browser/tanstack-router";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  notFound,
  Outlet,
  RouterProvider,
  useParams,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";

const cfg: { publicKey: string; endpoint: string; options: Partial<ObserveOptions> } = (window as any).__E2E__;
observe.init({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options });

const seen: { kind: string; message?: string }[] = [];

function Layout() {
  useEffect(() => {
    (window as any).__e2eSettled = true;
  }, []);
  return (
    <main>
      <nav>
        <Link id="to-home" to="/">
          Home
        </Link>{" "}
        <Link id="to-order" className="nav-link" to="/orders/$orderId" params={{ orderId: "8812" }}>
          Order
        </Link>{" "}
        <Link id="to-file" className="nav-link" to="/files/$" params={{ _splat: "2026/q3/report.pdf" }}>
          File
        </Link>{" "}
        <Link id="to-missing" className="nav-link" to="/missing/$id" params={{ id: "7" }}>
          Missing
        </Link>{" "}
        <Link id="to-broken" className="nav-link" to="/broken/$kind" params={{ kind: "loader" }}>
          Broken
        </Link>
      </nav>
      <Outlet />
    </main>
  );
}

function ErrorPage({ error }: ErrorComponentProps) {
  useObserveError(error);
  const message = (error as Error | undefined)?.message;
  seen.push({ kind: "errorComponent", message });
  return <p id="route-error">Something went wrong: {message}</p>;
}

function Order() {
  const { orderId } = useParams({ strict: false });
  return <h1 id="order">Order {orderId}</h1>;
}

const rootRoute = createRootRoute({ component: Layout });
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <h1 id="home">Shop</h1> }),
  createRoute({ getParentRoute: () => rootRoute, path: "orders/$orderId", component: Order }),
  createRoute({ getParentRoute: () => rootRoute, path: "files/$", component: () => <h1 id="files">File</h1> }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "missing/$id",
    loader: () => {
      throw notFound();
    },
    notFoundComponent: () => <h1 id="not-found">No such thing</h1>,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "broken/$kind",
    loader: () => {
      throw new TypeError("inventory service down");
    },
    component: () => <h1>never</h1>,
  }),
]);

const router = withObserveRouter(
  createRouter({ routeTree, basepath: "/tanstack", defaultOnCatch: observeOnCatch, defaultErrorComponent: ErrorPage }),
);

// What types an app's links: each `to` above is checked against the routes.
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!, observeRootErrorHandlers()).render(<RouterProvider router={router} />);

(window as any).e2e = { observe, seen, router };
(window as any).__e2eReady = true;
