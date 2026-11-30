/**
 * The React Router adapter's cases, run once per major: each spec file
 * mocks `react-router` with that version (v6 through react-router-dom, which
 * re-exports it) and passes the same module in, so the adapter and the
 * routers these cases build share one copy of React Router.
 */
import { act, createElement as el, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as ReactRouter from "react-router";
import { ObserveErrorBoundary, observeRootErrorHandlers } from "../react/index";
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
  ObserveRoutes,
  Routes,
  useObserveRouteError,
  useRoutes,
} from "./index";

type RR = typeof ReactRouter & {
  BrowserRouter: any;
  createBrowserRouter: any;
  RouterProvider: any;
};

export function routerCases(rr: RR): void {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  let h: Harness;
  let root: Root;

  beforeEach(() => {
    h = createHarness();
    vi.useRealTimers();
    start({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT });

    // v6 and v7 warn about future flags; React logs what boundaries catch.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    stop();
  });

  const views = () => h.views().map((v) => [v.url, v.rt]);

  describe("data router: ObserveRoutes", () => {
    const routes = (extra: object[] = []) => [
      {
        path: "/",
        element: el("main", null, el(ObserveRoutes), el(rr.Outlet)),
        children: [
          { index: true, element: "home" },
          {
            path: "orders/:id",
            element: el(rr.Outlet),
            children: [
              { index: true, element: "order" },
              { path: "items/:itemId", element: "item" },
            ],
          },
          { path: "files/*", element: "files" },
          { path: "about", element: "about" },
          ...extra,
        ],
      },
    ];

    async function mount(router: any) {
      root = createRoot(document.createElement("div"));
      await act(async () => root.render(el(rr.RouterProvider, { router })));

      return (to: string) => act(async () => void (await router.navigate(to)));
    }

    it("gives a route with an optional param one name, as written, with or without its value", async () => {
      const go = await mount(
        rr.createBrowserRouter(
          routes([{ path: "docs/:lang?/intro", element: "docs" }]),
        ),
      );

      await go("/docs/en/intro");
      await go("/docs/intro");
      h.hide();

      // The name `./react`'s withObserveRouter and this entry's Routes give it too.
      expect(views()).toEqual([
        ["/", "/"],
        ["/docs/en/intro", "/docs/:lang?/intro"],
        ["/docs/intro", "/docs/:lang?/intro"],
      ]);
    });

    it("names every URL no other route matches by the app's catch-all route", async () => {
      const go = await mount(
        rr.createBrowserRouter(routes([{ path: "*", element: "not found" }])),
      );

      await go("/nope/8812");
      await go("/nope/8813/deeper");
      h.hide();

      expect(views()).toEqual([
        ["/", "/"],
        ["/nope/8812", "/:splat*"],
        ["/nope/8813/deeper", "/:splat*"],
      ]);
    });

    it("names each view by the template of the routes it matched", async () => {
      const go = await mount(rr.createBrowserRouter(routes()));

      // The last one changes only the query: no new view, and its template stays.
      for (const to of [
        "/orders/8812",
        "/orders/8812/items/3",
        "/files/2026/q3/report.pdf",
        "/files",
        "/about",
        "/about?tab=team",
      ])
        await go(to);

      h.hide();

      expect(views()).toEqual([
        ["/", "/"],
        ["/orders/8812", "/orders/:id"],
        ["/orders/8812/items/3", "/orders/:id/items/:itemId"],
        ["/files/2026/q3/report.pdf", "/files/:splat*"],
        ["/files", "/files/:splat*"],
        ["/about", "/about"],
      ]);
    });

    it("names a view whose route only changed its params, and the breadcrumbs between views", async () => {
      const go = await mount(rr.createBrowserRouter(routes()));

      await go("/orders/1");
      await go("/orders/2");
      observe.captureError(new Error("x"));
      h.hide();

      expect(views()).toEqual([
        ["/", "/"],
        ["/orders/1", "/orders/:id"],
        ["/orders/2", "/orders/:id"],
      ]);

      expect(h.errors()[0].bc!.map((b) => b.m)).toEqual([
        "/ → /orders/:id",
        "/orders/:id → /orders/:id",
      ]);
    });

    it("leaves a URL no route matches to the folded path", async () => {
      const go = await mount(rr.createBrowserRouter(routes()));

      await go("/nope/8812");
      h.hide();

      expect(views()).toEqual([
        ["/", "/"],
        ["/nope/8812", "/nope/:id"],
      ]);
    });

    it("names views under a basename without it", async () => {
      history.replaceState(null, "", "/shop/");

      const go = await mount(
        rr.createBrowserRouter(routes(), { basename: "/shop" }),
      );

      await go("/orders/8812");
      h.hide();
      expect(views().slice(-1)).toEqual([["/shop/orders/8812", "/orders/:id"]]);
    });
  });

  describe("data router: useObserveRouteError", () => {
    function ErrorPage(): ReactNode {
      useObserveRouteError();
      return "error";
    }

    const router = (loader: () => unknown) =>
      rr.createBrowserRouter([
        {
          path: "/",
          element: el("main", null, el(ObserveRoutes), el(rr.Outlet)),
          errorElement: el(ErrorPage),
          children: [
            { index: true, element: "home" },
            { path: "orders/:orderId", loader, element: "order" },
          ],
        },
      ]);

    async function visit(r: any, to: string) {
      root = createRoot(document.createElement("div"));
      await act(async () => root.render(el(rr.RouterProvider, { router: r })));
      await act(async () => void (await r.navigate(to)));
      h.hide();
    }

    it("reports a loader's error once, unhandled, on the view named by its route", async () => {
      const failure = new TypeError("orders service down");

      await visit(
        router(() => {
          throw failure;
        }),
        "/orders/8812",
      );

      expect(h.errors()).toEqual([
        expect.objectContaining({
          cls: "TypeError",
          msg: "orders service down",
          h: false,
          rt: "/orders/:orderId",
        }),
      ]);

      expect(views()).toEqual([
        ["/", "/"],
        ["/orders/8812", "/orders/:orderId"],
      ]);
    });

    it("sends a thrown 5xx response as an ErrorResponse, and no 4xx one", async () => {
      await visit(
        router(() => {
          throw new Response(null, {
            status: 503,
            statusText: "Service Unavailable",
          });
        }),
        "/orders/8812",
      );

      expect(h.errors().map((e) => [e.cls, e.msg, e.h, e.rt])).toEqual([
        ["ErrorResponse", "503 Service Unavailable", false, "/orders/:orderId"],
      ]);

      stop();
      h = createHarness();
      vi.useRealTimers();
      start({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT });
      await act(async () => root.unmount());

      await visit(
        router(() => {
          throw new Response(null, { status: 404, statusText: "Not Found" });
        }),
        "/orders/8812",
      );

      expect(h.errors()).toEqual([]);
    });

    it("reports a route that throws as it renders once, through the boundary and React's root handlers alike", async () => {
      const PriceTag = ({ price }: { price?: { amount: number } }) =>
        price!.amount.toFixed(2);

      const r = rr.createBrowserRouter([
        {
          path: "/",
          element: el("main", null, el(ObserveRoutes), el(rr.Outlet)),
          errorElement: el(ErrorPage),
          children: [
            { index: true, element: "home" },
            { path: "crash/:kind", element: el(PriceTag) },
          ],
        },
      ]);

      root = createRoot(
        document.createElement("div"),
        observeRootErrorHandlers(),
      );

      await act(async () => root.render(el(rr.RouterProvider, { router: r })));
      await act(async () => void (await r.navigate("/crash/render")));
      h.hide();

      // The errorElement replaced the element ObserveRoutes is in: the hook named the view before React's handlers ran.
      expect(h.errors()).toEqual([
        expect.objectContaining({
          cls: "TypeError",
          h: false,
          rt: "/crash/:kind",
        }),
      ]);

      expect(views()).toEqual([
        ["/", "/"],
        ["/crash/render", "/crash/:kind"],
      ]);
    });

    it("reports nothing for a URL no route matches", async () => {
      await visit(
        router(() => null),
        "/nope",
      );

      expect(h.errors()).toEqual([]);
    });
  });

  describe("declarative: Routes", () => {
    let navigate: (to: string) => void;

    function Grab(): null {
      navigate = rr.useNavigate();
      return null;
    }

    const PriceTag = ({ price }: { price?: { amount: number } }) =>
      price!.amount.toFixed(2);

    function Settings(): ReactNode {
      return el(
        Routes,
        null,
        el(rr.Route, { index: true, element: "settings" }),
        el(rr.Route, { path: "profile/:tab", element: "profile" }),
      );
    }

    const app = (basename?: string) =>
      el(
        rr.BrowserRouter,
        { basename },
        el(Grab),
        el(
          Routes,
          null,
          el(
            rr.Route,
            { path: "/", element: el(rr.Outlet) },
            el(rr.Route, { index: true, element: "home" }),
            el(rr.Route, { path: "orders/:orderId", element: "order" }),
            el(rr.Route, { path: "docs/:lang?/intro", element: "docs" }),
            el(rr.Route, { path: "settings/*", element: el(Settings) }),
            el(rr.Route, { path: "files/*", element: "files" }),
            el(rr.Route, {
              path: "crash/:kind",
              element: el(
                ObserveErrorBoundary,
                { fallback: "fallback", tags: { area: "pricing" } },
                el(PriceTag),
              ),
            }),
          ),
        ),
      );

    async function mount(element: ReturnType<typeof el>) {
      root = createRoot(
        document.createElement("div"),
        observeRootErrorHandlers(),
      );

      await act(async () => root.render(element));

      return (to: string) => act(async () => navigate(to));
    }

    it("names each view by the matched routes' template, descendant routes under their parent's", async () => {
      const go = await mount(app());

      for (const to of [
        "/orders/8812",
        "/docs/en/intro",
        "/docs/intro",
        "/settings",
        "/settings/profile/email",
        "/settings/profile/billing",
        "/files/a/b",
        "/orders/8813",
        "/nope/8812",
      ]) {
        await go(to);
      }

      h.hide();

      expect(views()).toEqual([
        ["/", "/"],
        ["/orders/8812", "/orders/:orderId"],
        ["/docs/en/intro", "/docs/:lang?/intro"],
        ["/docs/intro", "/docs/:lang?/intro"],
        ["/settings", "/settings"],
        ["/settings/profile/email", "/settings/profile/:tab"],
        ["/settings/profile/billing", "/settings/profile/:tab"],
        ["/files/a/b", "/files/:splat*"],
        ["/orders/8813", "/orders/:orderId"],
        ["/nope/8812", "/nope/:id"],
      ]);
    });

    it("names the breadcrumbs between views by the templates", async () => {
      const go = await mount(app());

      await go("/orders/8812");
      await go("/settings/profile/email");
      observe.captureError(new Error("x"));
      h.hide();

      expect(h.errors()[0].bc!.map((b) => b.m)).toEqual([
        "/ → /orders/:orderId",
        "/orders/:orderId → /settings/profile/:tab",
      ]);
    });

    it("names a view before a route that throws as it renders reports its error", async () => {
      const go = await mount(app());

      await go("/crash/render");
      h.hide();

      expect(h.errors()).toEqual([
        expect.objectContaining({
          cls: "TypeError",
          h: false,
          rt: "/crash/:kind",
          tg: { area: "pricing" },
        }),
      ]);
    });

    it("names views under a basename without it", async () => {
      history.replaceState(null, "", "/shop");

      const go = await mount(app("/shop"));

      await go("/orders/8812");
      h.hide();

      expect(views().slice(-1)).toEqual([
        ["/shop/orders/8812", "/orders/:orderId"],
      ]);
    });

    it("useRoutes names views from route objects", async () => {
      function App() {
        return useRoutes([
          {
            path: "/",
            children: [
              { index: true, element: "home" },
              { path: "orders/:orderId", element: "order" },
            ],
          },
        ]);
      }

      const go = await mount(el(rr.BrowserRouter, null, el(Grab), el(App)));

      await go("/orders/8812");
      h.hide();

      expect(views()).toEqual([
        ["/", "/"],
        ["/orders/8812", "/orders/:orderId"],
      ]);
    });
  });
}
