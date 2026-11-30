import { createApp, defineComponent, h, type App } from "vue";
import {
  createMemoryHistory,
  createRouter,
  createWebHistory,
  RouterView,
  type Router,
  type RouteRecordRaw,
} from "vue-router";
import {
  createHarness,
  ENDPOINT,
  PUBLIC_KEY,
  stop,
  type Harness,
} from "../../test/harness";
import {
  observe,
  observePlugin,
  routeTemplateOf,
  type RouteLike,
  type RouterLike,
} from "./index";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

const OPTIONS = { publicKey: PUBLIC_KEY, endpoint: ENDPOINT };
const Page = defineComponent({ render: () => h("p", "page") });
const Outlet = defineComponent({ render: () => h(RouterView) });

const routes: RouteRecordRaw[] = [
  { path: "/", component: Page },
  {
    path: "/orders",
    component: Outlet,
    children: [
      { path: "", component: Page },
      {
        path: ":id(\\d+)",
        component: Outlet,
        children: [
          { path: "", component: Page },
          { path: "items/:itemId", component: Page },
        ],
      },
    ],
  },
  { path: "/products/:slug", component: Page },
  { path: "/old-orders/:id", redirect: (to) => `/orders/${to.params.id}` },
  { path: "/files/:path+", component: Page },
  { path: "/users/:id?", component: Page },
  { path: "/:pathMatch(.*)*", component: Page },
];

let harness: Harness;
const apps: App[] = [];
const routers: Router[] = [];

beforeEach(() => {
  harness = createHarness();
  vi.useRealTimers();
});

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  for (const router of routers.splice(0)) router.options.history.destroy();
  stop();
});

const routerOf = (): Router => {
  const router = createRouter({ history: createWebHistory(), routes });

  routers.push(router);

  return router;
};

const mount = (app: App): App => {
  apps.push(app);
  app.mount(document.createElement("div"));

  return app;
};

const views = () => harness.views().map((v) => [v.nav, v.url, v.rt]);

describe("route templates", () => {
  it("names each view by its route template, the first navigation included", async () => {
    // A slug the path fold would keep: only the router's template names it.
    history.replaceState(null, "", "/products/blue-widget");

    const router = routerOf();

    mount(createApp(Outlet).use(router).use(observePlugin, OPTIONS));
    await router.isReady();

    for (const path of [
      "/orders/8812",
      "/orders/8812/items/3",
      "/old-orders/77",
      "/files/a/b/c",
      "/users",
      "/no/such/page",
      "/orders",
    ]) {
      await router.push(path);
    }

    observe.captureError(new Error("after the navigations"));
    harness.hide();

    expect(views()).toEqual([
      ["load", "/products/blue-widget", "/products/:slug"],
      ["push", "/orders/8812", "/orders/:id"],
      ["push", "/orders/8812/items/3", "/orders/:id/items/:itemId"],
      ["push", "/orders/77", "/orders/:id"],
      ["push", "/files/a/b/c", "/files/:path*"],
      ["push", "/users", "/users/:id?"],
      ["push", "/no/such/page", "/:pathMatch*"],
      ["push", "/orders", "/orders"],
    ]);

    // The templates' `?` and `*` as sent, through the breadcrumbs' masking too.
    expect(harness.errors()[0].bc!.map((b) => [b.k, b.m])).toEqual([
      ["nav", "/products/:slug → /orders/:id"],
      ["nav", "/orders/:id → /orders/:id/items/:itemId"],
      ["nav", "/orders/:id/items/:itemId → /orders/:id"],
      ["nav", "/orders/:id → /files/:path*"],
      ["nav", "/files/:path* → /users/:id?"],
      ["nav", "/users/:id? → /:pathMatch*"],
      ["nav", "/:pathMatch* → /orders"],
    ]);
  });

  it("finds a router the app installs after the plugin, before its first navigation settles", async () => {
    history.replaceState(null, "", "/products/blue-widget");

    const router = routerOf();

    mount(createApp(Outlet).use(observePlugin, OPTIONS).use(router));
    await router.isReady();
    await router.push("/orders/8812");
    harness.hide();

    expect(views()).toEqual([
      ["load", "/products/blue-widget", "/products/:slug"],
      ["push", "/orders/8812", "/orders/:id"],
    ]);
  });

  it("takes the router from the options, and names the view on screen when it has already navigated", async () => {
    history.replaceState(null, "", "/products/blue-widget");

    const router = routerOf();

    // Navigated before the SDK started, and never installed on this app.
    await router.push("/products/blue-widget");

    mount(
      createApp({ render: () => h("p") }).use(observePlugin, {
        ...OPTIONS,
        router,
      }),
    );

    await router.push("/orders/8812");
    harness.hide();

    expect(views()).toEqual([
      ["load", "/products/blue-widget", "/products/:slug"],
      ["push", "/orders/8812", "/orders/:id"],
    ]);
  });

  it("leaves the view's name alone when a navigation fails", async () => {
    const router = routerOf();

    router.beforeEach((to) => to.path !== "/orders/1");
    mount(createApp(Outlet).use(router).use(observePlugin, OPTIONS));
    await router.isReady();
    await router.push("/products/blue-widget");
    expect(await router.push("/orders/1")).toBeTruthy(); // aborted by the guard
    expect(await router.push("/products/blue-widget")).toBeTruthy(); // duplicated
    harness.hide();

    expect(views()).toEqual([
      ["load", "/", "/"],
      ["push", "/products/blue-widget", "/products/:slug"],
    ]);
  });

  it("names a back navigation's own view when the router settles it before the SDK has seen its popstate", () => {
    // A router driven by hand, in the order a browser runs a back
    // navigation when the router's popstate listener came before the SDK's:
    // the URL moves, the router settles (and renders) in the microtasks
    // after its listener, and only then does the SDK's listener run.
    const guards: Parameters<RouterLike["afterEach"]>[0][] = [];

    const route = (path?: string): RouteLike => ({
      matched: path ? [{ path }] : [],
    });

    const router: RouterLike = {
      currentRoute: { value: route() },
      afterEach: (guard) => (guards.push(guard), () => {}),
    };

    const settle = (path: string) => {
      const from = router.currentRoute.value;

      router.currentRoute.value = route(path);
      for (const guard of guards) guard(router.currentRoute.value, from);
    };

    history.replaceState(null, "", "/products/blue-widget");

    mount(
      createApp({ render: () => h("p") }).use(observePlugin, {
        ...OPTIONS,
        router,
      }),
    );

    settle("/products/:slug");
    history.pushState(null, "", "/orders/8812"); // the SDK starts the view, then the router settles
    settle("/orders/:id(\\d+)");

    const order = observe.currentTraceId();

    // Back: the URL moves past the SDK (the unpatched method), and the router
    // settles first: naming the route starts its view, before the render…
    History.prototype.replaceState.call(
      history,
      null,
      "",
      "/products/blue-widget",
    );

    settle("/products/:slug");

    const back = observe.currentTraceId();

    expect(back).not.toBe(order);

    // …and the SDK's own listener, when it runs, starts nothing more.
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(observe.currentTraceId()).toBe(back);
    harness.hide();

    expect(views()).toEqual([
      ["load", "/products/blue-widget", "/products/:slug"],
      ["push", "/orders/8812", "/orders/:id"],
      ["back", "/products/blue-widget", "/products/:slug"],
    ]);
  });

  it("finds a router the app installs after mounting, in the same task", async () => {
    history.replaceState(null, "", "/products/blue-widget");

    const router = routerOf();

    const app = mount(
      createApp({ render: () => h("p") }).use(observePlugin, OPTIONS),
    );

    app.use(router);
    await router.isReady();
    harness.hide();

    expect(views()).toEqual([
      ["load", "/products/blue-widget", "/products/:slug"],
    ]);
  });

  it("stops naming views once the app unmounts", async () => {
    const router = routerOf();
    const app = createApp(Outlet).use(router).use(observePlugin, OPTIONS);

    app.mount(document.createElement("div"));
    await router.isReady();
    app.unmount();
    await router.push("/products/blue-widget");
    harness.hide();

    // Folded from the path: the slug stays.
    expect(views().map(([, url, rt]) => [url, rt])).toEqual([
      ["/", "/"],
      ["/products/blue-widget", "/products/blue-widget"],
    ]);
  });
});

describe("errors", () => {
  const PriceTag = defineComponent({
    name: "PriceTag",
    props: { price: Object },
    setup: (props) => () =>
      h("span", (props.price as { amount: number }).amount.toFixed(2)),
  });

  it("reports what reaches errorHandler as unhandled, tagged with the component and Vue's info, then calls the app's own handler", () => {
    const own = vi.fn();
    const app = createApp({ render: () => h(PriceTag) });

    app.config.errorHandler = own;
    mount(app.use(observePlugin, OPTIONS));
    expect(own).toHaveBeenCalledTimes(1);

    expect(own).toHaveBeenCalledWith(
      expect.any(TypeError),
      expect.objectContaining({ $: expect.anything() }),
      "render function",
    );

    harness.hide();

    expect(harness.errors()).toEqual([
      expect.objectContaining({
        cls: "TypeError",
        h: false,
        tg: { "vue.component": "PriceTag", "vue.info": "render function" },
      }),
    ]);

    expect(harness.errors()[0].msg).toBe(own.mock.calls[0][0].message);
  });

  it("chains a handler the app sets after the plugin, before mounting or just after", async () => {
    const before = vi.fn();

    const first = createApp({ render: () => h(PriceTag) }).use(
      observePlugin,
      OPTIONS,
    );

    first.config.errorHandler = before;
    mount(first); // PriceTag throws as it mounts
    expect(before).toHaveBeenCalledTimes(1);

    const after = vi.fn();

    const Thrower = defineComponent({
      name: "Thrower",
      setup: () => () =>
        h("button", {
          onClick: () => {
            throw new RangeError("after mounting");
          },
        }),
    });

    const el = document.createElement("div");

    const second = createApp({ render: () => h(Thrower) }).use(
      observePlugin,
      OPTIONS,
    );

    apps.push(second);
    second.mount(el);
    second.config.errorHandler = after;
    await Promise.resolve();
    el.querySelector("button")!.click();
    expect(after).toHaveBeenCalledTimes(1);
    harness.hide();

    expect(
      harness.errors().map((e) => [e.cls, e.h, e.tg?.["vue.component"]]),
    ).toEqual([
      ["TypeError", false, "PriceTag"],
      ["RangeError", false, "Thrower"],
    ]);
  });

  it("reports once, and calls every handler once, when a library chains the plugin's handler", () => {
    const original = vi.fn();
    const library = vi.fn();
    const app = createApp({ render: () => h(PriceTag) });

    app.config.errorHandler = original;
    app.use(observePlugin, OPTIONS);

    // A library installed after the plugin that keeps the handler it found.
    const found = app.config.errorHandler!;

    app.config.errorHandler = (err, instance, info) => {
      library(err);
      found(err, instance, info);
    };

    mount(app);
    expect(library).toHaveBeenCalledTimes(1);
    expect(original).toHaveBeenCalledTimes(1);
    harness.hide();
    expect(harness.errors()).toHaveLength(1);
  });

  it("logs the error, as Vue does, when the app set no handler of its own", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    mount(createApp({ render: () => h(PriceTag) }).use(observePlugin, OPTIONS));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBeInstanceOf(TypeError);
    harness.hide();
    expect(harness.errors()).toHaveLength(1);
  });

  it("tags an event handler's error, and a production build's info, in Vue's words", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const Checkout = defineComponent({
      name: "Checkout",
      setup: () => () =>
        h("button", {
          onClick: () => {
            throw new RangeError("in a click handler");
          },
        }),
    });

    const el = document.createElement("div");

    const app = createApp({ render: () => h(Checkout) }).use(
      observePlugin,
      OPTIONS,
    );

    apps.push(app);
    app.mount(el);
    el.querySelector("button")!.click();

    // A production build passes a link to Vue's error reference (3.4 and
    // later) or the bare code (3.3); a development build, words.
    for (const info of [
      "https://vuejs.org/error-reference/#runtime-1",
      "bum",
      14,
      "https://vuejs.org/error-reference/#runtime-99",
      "updated",
    ]) {
      app.config.errorHandler!(new Error(String(info)), null, info as string);
    }

    harness.hide();

    expect(harness.errors().map((e) => [e.cls, e.tg])).toEqual([
      [
        "RangeError",
        { "vue.component": "Checkout", "vue.info": "native event handler" },
      ],
      ["Error", { "vue.info": "render function" }],
      ["Error", { "vue.info": "beforeUnmount hook" }],
      ["Error", { "vue.info": "scheduler flush" }],
      [
        "Error",
        { "vue.info": "https://vuejs.org/error-reference/#runtime-99" },
      ],
      ["Error", { "vue.info": "updated" }],
    ]);
  });
});

describe("on Vue 2", () => {
  it("warns once and starts nothing, so the app still boots", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // What Vue 2's `Vue.use(plugin, options)` passes: the Vue constructor,
    // whose config has no globalProperties.
    const Vue2 = {
      version: "2.7.16",
      config: { errorHandler: undefined as unknown, silent: false },
      mixin() {},
      use() {},
    };

    const router = { currentRoute: { matched: [] }, afterEach: () => () => {} };

    expect(() =>
      observePlugin.install(Vue2 as unknown as App, OPTIONS),
    ).not.toThrow();

    expect(() =>
      observePlugin.install(Vue2 as unknown as App, {
        ...OPTIONS,
        router: router as unknown as RouterLike,
      }),
    ).not.toThrow();

    await new Promise((resolve) => setTimeout(resolve));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toMatch(/needs Vue 3\.3 or later/);
    expect(Vue2.config.errorHandler).toBeUndefined();
    expect(Vue2).not.toHaveProperty("mount");
    expect(observe.currentTraceId()).toBeUndefined();
    harness.hide();
    expect(harness.views()).toEqual([]);
  });
});

describe("routeTemplateOf", () => {
  const template = (path: string) =>
    routeTemplateOf({ matched: [{ path: "/layout" }, { path }] });

  it("reads vue-router's path syntax as the SDK's templates", () => {
    expect(template("/")).toBe("/");
    expect(template("/orders/:id")).toBe("/orders/:id");
    expect(template("/orders/:id(\\d+)")).toBe("/orders/:id");
    expect(template("/users/:id?")).toBe("/users/:id?");
    expect(template("/users/:id(\\d+)?/posts")).toBe("/users/:id?/posts");
    expect(template("/files/:path+")).toBe("/files/:path*");
    expect(template("/files/:path*")).toBe("/files/:path*");
    expect(template("/tags/:ids(\\d+)+")).toBe("/tags/:ids*");
    expect(template("/tags/:ids(\\d+)*")).toBe("/tags/:ids*");

    // Catch-alls: repeatable, or a regexp that spans segments.
    expect(template("/:pathMatch(.*)*")).toBe("/:pathMatch*");
    expect(template("/:catchAll(.*)")).toBe("/:catchAll*");
    expect(template("/:pathMatch(.*)?")).toBe("/:pathMatch*");
    expect(template("/docs/:rest(.+)")).toBe("/docs/:rest*");
    expect(template("/docs/:page([^/]+)")).toBe("/docs/:page");

    // Params within a segment, regexps with their own brackets and escapes.
    expect(template("/:lang(en|fr)/about")).toBe("/:lang/about");

    expect(template("/:lang([a-z]{2})-:region/shop")).toBe(
      "/:lang-:region/shop",
    );

    expect(template("/report_:year(\\d{4}).pdf")).toBe("/report_:year.pdf");
    expect(template("/file.:ext")).toBe("/file.:ext");
    expect(template("/:id(a\\)b)/x")).toBe("/:id/x");
    expect(template("/time\\:now/:id")).toBe("/time:now/:id");
  });

  it("names a real router's matches: nested, aliased, and nothing for no match", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/users/:id(\\d+)",
          alias: "/u/:id(\\d+)",
          component: Outlet,
          children: [{ path: "posts/:postId?", component: Page }],
        },
        { path: "/docs/:chapters+", component: Page },
        { path: "/:lang(en|fr)/about", component: Page },
      ],
    });

    expect(routeTemplateOf(router.resolve("/users/5/posts"))).toBe(
      "/users/:id/posts/:postId?",
    );

    // An alias names the view as its URL matched.
    expect(routeTemplateOf(router.resolve("/u/5/posts/9"))).toBe(
      "/u/:id/posts/:postId?",
    );

    expect(routeTemplateOf(router.resolve("/docs/a/b"))).toBe(
      "/docs/:chapters*",
    );

    expect(routeTemplateOf(router.resolve("/fr/about"))).toBe("/:lang/about");
    expect(routeTemplateOf(router.resolve("/nowhere"))).toBeUndefined();
  });
});
