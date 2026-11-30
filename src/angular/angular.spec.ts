import "@angular/compiler";
import { BrowserPlatformLocation, PlatformLocation } from "@angular/common";
import { ErrorHandler } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { provideRouter, Router, type Routes } from "@angular/router";
import { client } from "../core/client";
import {
  createHarness,
  ENDPOINT,
  PUBLIC_KEY,
  stop,
  type Harness,
} from "../../test/harness";
import { ObserveErrorHandler, provideObserve, routeTemplateOf } from "./index";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

const routes: Routes = [
  { path: "", pathMatch: "full", children: [] },
  {
    path: "shop",
    children: [
      { path: "", children: [{ path: "orders/:id", children: [] }] },
      { path: "cart", children: [] },
    ],
  },
  { path: "old-orders/:id", redirectTo: "shop/orders/:id" },
  { path: "**", children: [] },
];

let h: Harness;

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  h = createHarness();
  vi.useRealTimers();

  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes),
      provideObserve({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT }),
      // TestBed fakes navigation by default; the SDK watches the real history.
      {
        provide: PlatformLocation,
        useFactory: () => new BrowserPlatformLocation(),
      },
    ],
  });
});

afterEach(() => {
  TestBed.resetTestingModule();
  stop();
});

it("starts the SDK and names each view by its route template", async () => {
  const router = TestBed.inject(Router);

  expect(client.currentTraceId()).toBeDefined();
  await router.navigateByUrl("/shop/orders/8812");
  await router.navigateByUrl("/old-orders/77");
  await router.navigateByUrl("/shop/cart");
  await router.navigateByUrl("/no/such/page");
  h.hide();

  expect(h.views().map((v) => [v.url, v.rt])).toEqual([
    ["/", "/"],
    ["/shop/orders/8812", "/shop/orders/:id"],
    ["/shop/orders/77", "/shop/orders/:id"],
    ["/shop/cart", "/shop/cart"],
    // The wildcard route, named as the other adapters name a catch-all.
    ["/no/such/page", "/:splat*"],
  ]);
});

it("names navigation breadcrumbs by the route templates set after each change", async () => {
  const router = TestBed.inject(Router);

  await router.navigateByUrl("/shop/orders/8812");
  await router.navigateByUrl("/old-orders/77");
  await router.navigateByUrl("/shop/cart");
  client.captureError(new Error("x"));
  h.hide();

  expect(h.errors()[0].bc!.map((b) => [b.k, b.m])).toEqual([
    ["nav", "/ → /shop/orders/:id"],
    ["nav", "/shop/orders/:id → /shop/orders/:id"],
    ["nav", "/shop/orders/:id → /shop/cart"],
  ]);
});

it("reports what reaches ErrorHandler, then delegates to Angular's", () => {
  const handler = TestBed.inject(ErrorHandler);

  // Angular's own handler, reporting: nothing of the application's is replaced.
  expect(handler).not.toBeInstanceOf(ObserveErrorHandler);

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const error = new TypeError("in a template");

  handler.handleError(error);
  expect(log).toHaveBeenCalled();
  h.hide();

  expect(h.errors()).toEqual([
    expect.objectContaining({
      cls: "TypeError",
      msg: "in a template",
      h: false,
    }),
  ]);
});

describe("an application with an ErrorHandler of its own", () => {
  class OwnHandler extends ErrorHandler {
    readonly seen: unknown[] = [];
    override handleError(error: unknown): void {
      this.seen.push(error);
    }
  }

  it.each(["before", "after"] as const)(
    "keeps it running, listed %s provideObserve(), and reports through it",
    (order) => {
      TestBed.resetTestingModule();

      const own = { provide: ErrorHandler, useClass: OwnHandler };
      const sdk = provideObserve({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT });

      TestBed.configureTestingModule({
        providers: [
          provideRouter(routes),
          ...(order == "before" ? [own, sdk] : [sdk, own]),
        ],
      });

      const handler = TestBed.inject(ErrorHandler) as OwnHandler;

      expect(handler).toBeInstanceOf(OwnHandler);

      const error = new TypeError("in a template");

      handler.handleError(error);
      expect(handler.seen).toEqual([error]);
      h.hide();

      expect(h.errors()).toEqual([
        expect.objectContaining({
          cls: "TypeError",
          msg: "in a template",
          h: false,
        }),
      ]);
    },
  );

  it("reports once when the handler is ObserveErrorHandler itself, and gives the handler back on destroy", () => {
    TestBed.resetTestingModule();

    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorHandler, useClass: ObserveErrorHandler },
        provideObserve({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT }),
      ],
    });

    vi.spyOn(console, "error").mockImplementation(() => {});
    TestBed.inject(ErrorHandler).handleError(new Error("once"));
    h.hide();
    expect(h.errors()).toHaveLength(1);

    TestBed.resetTestingModule();

    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorHandler, useClass: OwnHandler },
        provideObserve({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT }),
      ],
    });

    const handler = TestBed.inject(ErrorHandler) as OwnHandler;

    expect(Object.prototype.hasOwnProperty.call(handler, "handleError")).toBe(
      true,
    );

    TestBed.resetTestingModule();

    expect(Object.prototype.hasOwnProperty.call(handler, "handleError")).toBe(
      false,
    );

    handler.handleError(new Error("after destroy"));
    expect(handler.seen).toHaveLength(1);
  });
});

it("reads a template from a snapshot tree", () => {
  const snapshot = (path: string | undefined, child: unknown = null) => ({
    routeConfig: path === undefined ? null : { path },
    firstChild: child,
  });

  expect(
    routeTemplateOf(
      snapshot(
        undefined,
        snapshot("", snapshot("users/:id", snapshot("posts"))),
      ) as never,
    ),
  ).toBe("/users/:id/posts");

  expect(routeTemplateOf(snapshot(undefined) as never)).toBe("/");
});
