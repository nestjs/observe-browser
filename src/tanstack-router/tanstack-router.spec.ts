import { act, createElement as el } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  RouterProvider,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { observeRootErrorHandlers } from "../react/index";
import {
  createHarness,
  ENDPOINT,
  PUBLIC_KEY,
  start,
  stop,
  type Harness,
} from "../../test/harness";
import {
  observe,
  observeOnCatch,
  useObserveError,
  withObserveRouter,
  type TanStackRouterLike,
} from "./index";
import { pathTemplate, routeIdTemplate } from "./template";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let h: Harness;
let root: Root | undefined;

beforeEach(() => {
  h = createHarness();
  vi.useRealTimers();
  start({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await act(async () => root?.unmount());
  root = undefined;
  stop();
});

const views = () => h.views().map((v) => [v.url, v.rt]);

function ErrorPage({ error }: ErrorComponentProps) {
  useObserveError(error);
  return el("p", null, "something went wrong");
}

const PriceTag = ({ price }: { price?: { amount: number } }) =>
  price!.amount.toFixed(2);

function app() {
  const rootRoute = createRootRoute({ component: () => el(Outlet) });

  const orders = createRoute({
    getParentRoute: () => rootRoute,
    path: "orders",
  });

  const auth = createRoute({
    getParentRoute: () => rootRoute,
    id: "_auth",
    component: () => el(Outlet),
  });

  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => "home",
    }),
    orders.addChildren([
      createRoute({
        getParentRoute: () => orders,
        path: "/",
        component: () => "orders",
      }),
      createRoute({
        getParentRoute: () => orders,
        path: "$orderId",
        component: () => "order",
      }),
    ]),
    auth.addChildren([
      createRoute({
        getParentRoute: () => auth,
        path: "settings",
        component: () => "settings",
      }),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "files/$",
      component: () => "files",
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "{-$lang}/about",
      component: () => "about",
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "boom/$kind",
      loader: () => {
        throw new TypeError("orders service down");
      },
      component: () => "never",
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "missing/$id",
      loader: () => {
        throw notFound();
      },
      component: () => "never",
      notFoundComponent: () => "no such thing",
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "crash/$kind",
      component: () => el(PriceTag),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "gone/$id",
      component: () => {
        throw notFound();
      },
      notFoundComponent: () => "gone",
    }),
  ]);

  return createRouter({
    routeTree,
    defaultOnCatch: observeOnCatch,
    defaultErrorComponent: ErrorPage,
  });
}

async function mount(router: ReturnType<typeof app>, handlers = false) {
  root = createRoot(
    document.createElement("div"),
    handlers ? observeRootErrorHandlers() : {},
  );

  await act(async () => root!.render(el(RouterProvider, { router })));

  return (to: string) =>
    act(async () => void (await router.navigate({ to } as never)));
}

it("names each view by the deepest match's fullPath, as a template", async () => {
  const go = await mount(withObserveRouter(app()));

  for (const to of [
    "/orders",
    "/orders/8812",
    "/settings",
    "/files/2026/q3/report.pdf",
    "/en/about",
    "/about",
    "/orders/8813",
    "/nope/8812",
  ])
    await go(to);

  h.hide();

  expect(views()).toEqual([
    ["/", "/"],
    ["/orders", "/orders"],
    ["/orders/8812", "/orders/:orderId"],
    ["/settings", "/settings"],
    ["/files/2026/q3/report.pdf", "/files/:_splat*"],
    ["/en/about", "/:lang?/about"],
    ["/about", "/:lang?/about"],
    ["/orders/8813", "/orders/:orderId"],
    // No route matched: the folded path stays.
    ["/nope/8812", "/nope/:id"],
  ]);
});

it("names the navigation breadcrumbs by the templates", async () => {
  const go = await mount(withObserveRouter(app()));

  await go("/orders/8812");
  await go("/files/a/b");
  observe.captureError(new Error("x"));
  h.hide();

  expect(h.errors()[0].bc!.map((b) => b.m)).toEqual([
    "/ → /orders/:orderId",
    "/orders/:orderId → /files/:_splat*",
  ]);
});

it("names a router that loaded before it was handed over", async () => {
  history.replaceState(null, "", "/orders/8812");

  const router = app();

  await router.load();
  withObserveRouter(router);
  h.hide();
  expect(views().slice(-1)).toEqual([["/orders/8812", "/orders/:orderId"]]);
});

it("names a server-rendered first view, resolved without onResolved, once it has rendered (TanStack Start)", async () => {
  history.replaceState(null, "", "/orders/8812");

  const router = withObserveRouter(app());

  // What Start's hydrate() does with the server's matches: commits them as resolved, emitting nothing.
  const stores = (router as any).stores;

  stores.setMatches(
    router
      .matchRoutes(router.state.location)
      .map((m: object) => ({ ...m, status: "success" })),
  );

  stores.status.set("idle");
  stores.resolvedLocation.set(stores.location.get());
  observe.captureError(new Error("before it rendered"));
  await mount(router);
  observe.captureError(new Error("after"));
  h.hide();

  // An error carries the view's route as it was when it was captured.
  expect(h.errors().map((e) => [e.msg, e.rt])).toEqual([
    ["before it rendered", "/orders/:id"],
    ["after", "/orders/:orderId"],
  ]);

  expect(views().slice(-1)).toEqual([["/orders/8812", "/orders/:orderId"]]);
});

it("leaves a server's router alone, which Start creates without a history", () => {
  const { routeTree } = app().options;
  const router = createRouter({ routeTree, isServer: true });

  vi.stubGlobal("window", undefined);
  expect(withObserveRouter(router)).toBe(router);
});

it("reports a loader's error once, unhandled, on the view named by its route", async () => {
  const go = await mount(withObserveRouter(app()), true);

  await go("/boom/loader");
  h.hide();

  expect(h.errors()).toEqual([
    expect.objectContaining({
      cls: "TypeError",
      msg: "orders service down",
      h: false,
      rt: "/boom/:kind",
    }),
  ]);
});

it("reports a route that throws as it renders, on the view named by its route", async () => {
  const go = await mount(withObserveRouter(app()), true);

  await go("/crash/render");
  h.hide();

  expect(h.errors()).toEqual([
    expect.objectContaining({ cls: "TypeError", h: false, rt: "/crash/:kind" }),
  ]);

  expect(h.errors()[0].fr?.[0]?.fn).toMatch(/PriceTag/);
});

it("reports no notFound() thrown by a loader", async () => {
  const go = await mount(withObserveRouter(app()), true);

  await go("/missing/8812");
  h.hide();
  expect(h.errors()).toEqual([]);
  expect(views().slice(-1)).toEqual([["/missing/8812", "/missing/:id"]]);
});

it("reports no notFound() thrown while rendering, which React's root handlers hear of", async () => {
  const go = await mount(withObserveRouter(app()), true);

  await go("/gone/8812");
  h.hide();
  expect(h.errors()).toEqual([]);
  expect(views().slice(-1)).toEqual([["/gone/8812", "/gone/:id"]]);
});

it("observeOnCatch and useObserveError leave TanStack Router's control-flow throws alone", () => {
  observeOnCatch(notFound());
  observeOnCatch(new Response(null, { status: 307 }));
  observeOnCatch({ isRedirect: true });
  observeOnCatch(undefined);
  observeOnCatch(new RangeError("kept"));
  h.hide();

  expect(h.errors().map((e) => [e.cls, e.msg, e.h])).toEqual([
    ["RangeError", "kept", false],
  ]);
});

describe("on any router of v1's shape", () => {
  function fake(fullPath?: string) {
    const listeners = new Map<string, () => void>();

    const router: TanStackRouterLike & { fire(event: string): void } = {
      state: { location: { pathname: "/" }, matches: [] },
      subscribe(event, fn) {
        listeners.set(event, fn);
        return () => listeners.delete(event);
      },
      fire: (event) => listeners.get(event)?.(),
    };

    const goTo = (pathname: string, routeId: string) => {
      history.pushState(null, "", pathname);

      router.state = {
        location: { pathname },
        matches: [
          { routeId: "__root__", pathname: "/" },
          { routeId, pathname, fullPath },
        ],
      };
    };

    return { router, goTo, listeners };
  }

  it("listens for loaded, resolved and rendered navigations", () => {
    const { router, listeners } = fake();

    withObserveRouter(router);

    expect([...listeners.keys()]).toEqual([
      "onLoad",
      "onResolved",
      "onRendered",
    ]);
  });

  it("names a hydrated first view on onRendered, from the route id without a fullPath", () => {
    const { router, goTo } = fake();

    withObserveRouter(router);
    goTo("/orders/8812", "/_auth/(shop)/orders_/$orderId");
    router.fire("onRendered");
    h.hide();

    expect(views()).toEqual([
      ["/", "/"],
      ["/orders/8812", "/orders/:orderId"],
    ]);
  });

  it("reads the route's fullPath from routesById when its match has none", () => {
    const { router, goTo } = fake();

    router.routesById = { "/_auth/orders/$id": { fullPath: "/orders/$id" } };
    withObserveRouter(router);
    goTo("/orders/8812", "/_auth/orders/$id");
    router.fire("onResolved");
    h.hide();
    expect(views().slice(-1)).toEqual([["/orders/8812", "/orders/:id"]]);
  });
});

describe("templates", () => {
  it.each([
    ["/", "/"],
    ["/orders/", "/orders"],
    ["/orders/$orderId", "/orders/:orderId"],
    ["/files/$", "/files/:_splat*"],
    ["/files/{$}", "/files/:_splat*"],
    ["/{-$lang}/about", "/:lang?/about"],
    ["/docs/{$id}.pdf", "/docs/:id.pdf"],
    ["/u/$userId/posts/$postId", "/u/:userId/posts/:postId"],
  ])("the path %s is %s", (path, template) =>
    expect(pathTemplate(path)).toBe(template),
  );

  it.each([
    ["__root__", "/"],
    ["/", "/"],
    ["/orders/", "/orders"],
    ["/_auth/settings", "/settings"],
    ["/(admin)/users/$id", "/users/:id"],
    ["/posts_/$postId/edit", "/posts/:postId/edit"],
    ["/_layout/files/$", "/files/:_splat*"],
  ])("the route id %s is %s", (id, template) =>
    expect(routeIdTemplate(id)).toBe(template),
  );
});
