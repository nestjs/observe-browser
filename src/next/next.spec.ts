import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { client } from "../core/client";
import {
  createHarness,
  ENDPOINT,
  PUBLIC_KEY,
  stop,
  type Harness,
} from "../../test/harness";
import {
  appRouteTemplate,
  initObserve,
  ObserveRoutes,
  pagesRouteTemplate,
  useObserveError,
} from "./index";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

const next = vi.hoisted(() => ({
  pathname: "/",
  params: {} as Record<string, string | string[]>,
  pages: null as null | {
    pathname: string;
    isReady: boolean;
    events: {
      on: (e: string, fn: () => void) => void;
      off: (e: string, fn: () => void) => void;
      emit: (e: string) => void;
    };
  },
}));

// On the server, as in a prerender under `cacheComponents`: no URL data.
const inBrowser = <T>(value: T): T => {
  if (typeof window == "undefined") throw new Error("outside of <Suspense>");
  return value;
};

vi.mock("next/navigation.js", () => ({
  usePathname: () => inBrowser(next.pathname),
  useParams: () => inBrowser(next.params),
}));

vi.mock("next/compat/router.js", () => ({ useRouter: () => next.pages }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let h: Harness;
let root: Root;

beforeEach(() => {
  h = createHarness();
  vi.useRealTimers();
  next.pathname = "/";
  next.params = {};
  next.pages = null;
  initObserve({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT });
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  stop();
});

const render = (element: ReturnType<typeof createElement>) =>
  act(async () => root.render(element));

describe("App Router", () => {
  it("names each view from the path and its params", async () => {
    expect(client.currentTraceId()).toBeDefined();
    await render(createElement(ObserveRoutes));

    for (const [path, params] of [
      ["/orders/8812", { id: "8812" }],
      ["/docs/guides/setup", { slug: ["guides", "setup"] }],
    ] as const) {
      history.pushState(null, "", path);
      next.pathname = path;
      next.params = params as never;
      await render(createElement(ObserveRoutes));
    }

    h.hide();

    expect(h.views().map((v) => v.rt)).toEqual([
      "/",
      "/orders/:id",
      "/docs/:slug*",
    ]);
  });

  it("names navigation breadcrumbs by the templates", async () => {
    await render(createElement(ObserveRoutes));

    for (const [path, params] of [
      ["/orders/8812", { id: "8812" }],
      ["/docs/guides/setup", { slug: ["guides", "setup"] }],
    ] as const) {
      history.pushState(null, "", path);
      next.pathname = path;
      next.params = params as never;
      await render(createElement(ObserveRoutes));
    }

    client.captureError(new Error("x"));
    h.hide();

    expect(h.errors()[0].bc!.map((b) => b.m)).toEqual([
      "/ → /orders/:id",
      "/orders/:id → /docs/:slug*",
    ]);
  });

  it("reads no URL data on the server, so a layout with it can be prerendered", () => {
    vi.stubGlobal("window", undefined);

    try {
      expect(renderToString(createElement(ObserveRoutes))).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["/orders/8812", { id: "8812" }, "/orders/:id"],
    [
      "/shop/12/items/12",
      { shopId: "12", itemId: "12" },
      "/shop/:shopId/items/:itemId",
    ],
    ["/new/users/new", { id: "new" }, "/new/users/:id"],
    ["/tags/caf%C3%A9", { tag: "café" }, "/tags/:tag"],
    ["/docs/a/b/c", { slug: ["a", "b", "c"] }, "/docs/:slug*"],
    ["/docs", {}, "/docs"],
    ["/", {}, "/"],
  ])("%s with %j is %s", (path, params, template) => {
    expect(appRouteTemplate(path, params)).toBe(template);
  });
});

describe("Pages Router", () => {
  it("names views from router.pathname on routeChangeComplete", async () => {
    const listeners = new Map<string, Set<() => void>>();

    next.pages = {
      pathname: "/orders/[id]",
      isReady: true,
      events: {
        on: (e, fn) =>
          listeners.set(e, (listeners.get(e) ?? new Set()).add(fn)),
        off: (e, fn) => listeners.get(e)?.delete(fn),
        emit: (e) => listeners.get(e)?.forEach((fn) => fn()),
      },
    };

    history.replaceState(null, "", "/orders/1");
    await render(createElement(ObserveRoutes));
    history.pushState(null, "", "/blog/2026/hello");
    next.pages.pathname = "/blog/[...slug]";
    next.pages.events.emit("routeChangeComplete");
    h.hide();

    expect(h.views().map((v) => [v.url, v.rt])).toEqual([
      ["/", "/"],
      ["/orders/1", "/orders/:id"],
      ["/blog/2026/hello", "/blog/:slug*"],
    ]);
  });

  it.each([
    ["/orders/[id]", "/orders/:id"],
    ["/docs/[[...slug]]", "/docs/:slug*"],
    ["/[locale]/blog/[...slug]", "/:locale/blog/:slug*"],
    ["/", "/"],
  ])("%s is %s", (pathname, template) =>
    expect(pagesRouteTemplate(pathname)).toBe(template),
  );
});

it("useObserveError reports an error boundary's error once, with its digest", async () => {
  const error = Object.assign(new Error("server render failed"), {
    digest: "1234567",
  });

  const Boundary = ({ e }: { e: Error }) => {
    useObserveError(e);
    return null;
  };

  await render(createElement(Boundary, { e: error }));
  await render(createElement(Boundary, { e: error }));
  h.hide();

  expect(h.errors()).toEqual([
    expect.objectContaining({
      msg: "server render failed",
      h: false,
      tg: { digest: "1234567" },
    }),
  ]);
});
