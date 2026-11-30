import { act, Component, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import {
  createHarness,
  ENDPOINT,
  PUBLIC_KEY,
  stop,
  start,
  type Harness,
} from "../../test/harness";
import {
  observe,
  ObserveErrorBoundary,
  observeRootErrorHandlers,
  routeTemplateOf,
  withObserveRouter,
} from "./index";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let h: Harness;

beforeEach(() => {
  h = createHarness();
  vi.useRealTimers();
  start({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT });
});

afterEach(() => stop());

it("names views by a data router's matched route templates", async () => {
  const router = withObserveRouter(
    createBrowserRouter([
      {
        path: "/",
        children: [
          { index: true },
          {
            path: "orders",
            children: [
              { index: true },
              { path: ":orderId", children: [{ path: "items/:itemId" }] },
            ],
          },
          { path: "/settings/*" },
        ],
      },
    ]),
  );

  await router.navigate("/orders/8812");
  await router.navigate("/orders/8812/items/3");
  await router.navigate("/settings/profile/email");
  await router.navigate("/orders");
  h.hide();
  router.dispose();

  expect(h.views().map((v) => [v.url, v.rt])).toEqual([
    ["/", "/"],
    ["/orders/8812", "/orders/:orderId"],
    ["/orders/8812/items/3", "/orders/:orderId/items/:itemId"],
    ["/settings/profile/email", "/settings/:splat*"],
    ["/orders", "/orders"],
  ]);
});

it("leaves a URL no route matches to the folded path, not to the layout its 404 renders in", async () => {
  const router = withObserveRouter(
    createBrowserRouter([
      {
        path: "/",
        children: [
          { index: true },
          { path: "orders/:orderId" },
          { path: "users/:id?" },
        ],
      },
    ]),
  );

  await router.navigate("/nope/8812");
  await router.navigate("/nope/8813/deeper");

  // A route with an optional param is one route, with or without its value.
  await router.navigate("/users");
  await router.navigate("/users/42");
  h.hide();
  router.dispose();

  expect(h.views().map((v) => [v.url, v.rt])).toEqual([
    ["/", "/"],
    ["/nope/8812", "/nope/:id"],
    ["/nope/8813/deeper", "/nope/:id/deeper"],
    ["/users", "/users/:id?"],
    ["/users/42", "/users/:id?"],
  ]);
});

it("names every unmatched URL by the app's catch-all route, and a view under a basename without it", async () => {
  history.replaceState(null, "", "/shop/");

  const router = withObserveRouter(
    createBrowserRouter(
      [
        {
          path: "/",
          children: [
            { index: true },
            { path: "orders/:orderId" },
            { path: "*" },
          ],
        },
      ],
      { basename: "/shop" },
    ),
  );

  await router.navigate("/orders/8812");
  await router.navigate("/nope/8812");
  h.hide();
  router.dispose();

  expect(
    h
      .views()
      .map((v) => [v.url, v.rt])
      .slice(-3),
  ).toEqual([
    ["/shop/", "/"],
    ["/shop/orders/8812", "/orders/:orderId"],
    ["/shop/nope/8812", "/:splat*"],
  ]);
});

it("names navigation breadcrumbs by the matched route templates", async () => {
  const router = withObserveRouter(
    createBrowserRouter([
      {
        path: "/",
        children: [
          { index: true },
          { path: "orders/:orderId", children: [{ path: "items/:itemId" }] },
        ],
      },
    ]),
  );

  await router.navigate("/orders/8812");
  await router.navigate("/orders/8812/items/3");
  observe.captureError(new Error("x"));
  h.hide();
  router.dispose();

  expect(h.errors()[0].bc!.map((b) => b.m)).toEqual([
    "/ → /orders/:orderId",
    "/orders/:orderId → /orders/:orderId/items/:itemId",
  ]);
});

it("joins relative and absolute paths", () => {
  const m = (...paths: (string | undefined)[]) =>
    paths.map((path) => ({ route: { path } }));

  expect(routeTemplateOf(m("/", "orders", ":id"))).toBe("/orders/:id");
  expect(routeTemplateOf(m(undefined, "shop/", "cart"))).toBe("/shop/cart");
  expect(routeTemplateOf(m("/app", "/admin", "users"))).toBe("/admin/users");
  expect(routeTemplateOf([])).toBe("/");
});

it("names a splat :splat*, as the React Router adapters do", () => {
  const m = (...paths: (string | undefined)[]) =>
    paths.map((path) => ({ route: { path } }));

  expect(routeTemplateOf(m("/", "files/*"))).toBe("/files/:splat*");
  expect(routeTemplateOf(m("/", "settings", "*"))).toBe("/settings/:splat*");
  expect(routeTemplateOf(m("*"))).toBe("/:splat*");
  expect(routeTemplateOf(m("/", "files/*", undefined))).toBe("/files/:splat*");
});

describe("ObserveErrorBoundary", () => {
  it("reports what it catches as unhandled and renders the fallback", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const container = document.createElement("div");
    const root = createRoot(container);
    const onError = vi.fn();

    const Broken = () => {
      throw new TypeError("render failed");
    };

    await act(async () => {
      root.render(
        createElement(
          ObserveErrorBoundary,
          {
            tags: { area: "orders" },
            onError,
            fallback: ({ error }: { error: unknown }) =>
              createElement("p", null, `oops: ${(error as Error).message}`),
          },
          createElement(Broken),
        ),
      );
    });

    expect(container.textContent).toBe("oops: render failed");

    expect(onError).toHaveBeenCalledWith(
      expect.any(TypeError),
      expect.objectContaining({ componentStack: expect.any(String) }),
    );

    await act(async () => root.unmount());
    h.hide();

    expect(h.errors()).toEqual([
      expect.objectContaining({
        cls: "TypeError",
        msg: "render failed",
        h: false,
        tg: { area: "orders" },
      }),
    ]);
  });
});

describe("observeRootErrorHandlers", () => {
  it("reports each kind, then calls yours or React's default", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const own = vi.fn();
    const handlers = observeRootErrorHandlers({ onCaughtError: own });

    handlers.onCaughtError(new Error("caught"), {});
    handlers.onRecoverableError(new Error("recovered"), {});
    expect(own).toHaveBeenCalledWith(expect.any(Error), {});

    expect(console.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: "recovered" }),
    );

    h.hide();

    expect(h.errors().map((e) => [e.msg, e.h])).toEqual([
      ["caught", false],
      ["recovered", true],
    ]);
  });

  it("leaves a TanStack Router notFound() to the router's boundary", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const handlers = observeRootErrorHandlers();

    handlers.onCaughtError(
      { isNotFound: true, routeId: "/orders/$orderId" },
      {},
    );

    handlers.onCaughtError(
      Object.assign(new Error("not a notFound"), { isNotFound: "yes" }),
      {},
    );

    h.hide();
    expect(h.errors().map((e) => e.msg)).toEqual(["not a notFound"]);
  });

  it("leaves what an ObserveErrorBoundary caught to it, its tags kept", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const onCaughtError = vi.fn();
    const container = document.createElement("div");

    const root = createRoot(
      container,
      observeRootErrorHandlers({ onCaughtError }),
    );

    const Broken = () => {
      throw new TypeError("price missing");
    };

    // React tells the root's onCaughtError before the boundary's componentDidCatch runs.
    await act(async () => {
      root.render(
        createElement(
          ObserveErrorBoundary,
          { tags: { area: "pricing" }, fallback: "x" },
          createElement(Broken),
        ),
      );
    });

    expect(onCaughtError).toHaveBeenCalledTimes(1);

    expect(onCaughtError.mock.calls[0][1].errorBoundary).toBeInstanceOf(
      ObserveErrorBoundary,
    );

    await act(async () => root.unmount());
    h.hide();

    expect(h.errors()).toEqual([
      expect.objectContaining({
        msg: "price missing",
        h: false,
        tg: { area: "pricing" },
      }),
    ]);
  });

  it("reports what another boundary caught, as unhandled", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    class Boundary extends Component<
      { children?: ReactNode },
      { failed: boolean }
    > {
      override state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      override render() {
        return this.state.failed ? "fallback" : this.props.children;
      }
    }

    const root = createRoot(
      document.createElement("div"),
      observeRootErrorHandlers(),
    );

    const Broken = () => {
      throw new TypeError("their boundary");
    };

    await act(async () => {
      root.render(createElement(Boundary, null, createElement(Broken)));
    });

    await act(async () => root.unmount());
    h.hide();

    expect(h.errors().map((e) => [e.msg, e.h, e.tg])).toEqual([
      ["their boundary", false, undefined],
    ]);
  });

  it("reports an uncaught render error from a real root once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const onUncaughtError = vi.fn();
    const container = document.createElement("div");

    const root = createRoot(
      container,
      observeRootErrorHandlers({ onUncaughtError }),
    );

    const Broken = () => {
      throw new RangeError("no boundary");
    };

    // Outside act(): act() keeps uncaught errors to rethrow them itself.
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    root.render(createElement(Broken));
    await vi.waitFor(() => expect(onUncaughtError).toHaveBeenCalled());
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    expect(onUncaughtError).toHaveBeenCalledTimes(1);
    h.hide();

    expect(h.errors().map((e) => [e.cls, e.msg, e.h])).toEqual([
      ["RangeError", "no boundary", false],
    ]);
  });
});
