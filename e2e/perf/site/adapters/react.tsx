// The perf harness's React page: an application whose root comes and goes.
// Each cycle unmounts the root and disposes its router, then mounts a new
// root under StrictMode with a new data router - wrapped by
// `withObserveRouter`, with `ObserveRoutes` in its layout and an
// `ObserveErrorBoundary` around it - and navigates once. What a cycle
// leaves behind is what the adapters keep of an application that is gone.
//
// window.__PERF__.options starts the SDK; without it (the control) the same
// page runs with the SDK bundled and never started.
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createBrowserRouter, Outlet, RouterProvider } from "react-router";
import { observe } from "@nestjs/observe-browser";
import { ObserveErrorBoundary, observeRootErrorHandlers, withObserveRouter } from "@nestjs/observe-browser/react";
import { ObserveRoutes } from "@nestjs/observe-browser/react-router";

const P = (window as any).__PERF__ || {};
if (P.options) observe.init(P.options);

const routes = [
  {
    path: "/",
    element: (
      <>
        <ObserveRoutes />
        <Outlet />
      </>
    ),
    children: [
      { index: true, element: <p>home</p> },
      { path: "orders/:orderId", element: <p>order</p> },
      { path: "*", element: <p>not found</p> },
    ],
  },
];

const made: WeakRef<object>[] = [];
let root: Root | undefined;
let router: ReturnType<typeof createBrowserRouter> | undefined;
const task = () => new Promise((resolve) => setTimeout(resolve));

async function cycle(i: number): Promise<void> {
  root?.unmount();
  router?.dispose();
  router = withObserveRouter(createBrowserRouter(routes, { basename: "/adapters/react" }));
  made.push(new WeakRef(router));
  root = createRoot(document.getElementById("app")!, observeRootErrorHandlers());
  root.render(
    <StrictMode>
      <ObserveErrorBoundary fallback={<p>failed</p>}>
        <RouterProvider router={router} />
      </ObserveErrorBoundary>
    </StrictMode>,
  );
  await task();
  await router.navigate(`/orders/${i}`);
}

(window as any).adapter = {
  async cycles(n: number) {
    for (let i = 0; i < n; i++) await cycle(i);
  },
  /** Routers made so far, and how many of them are still reachable. */
  made: () => made.length,
  alive: () => made.filter((ref) => ref.deref()).length,
  flush: () => observe.flush(),
};
