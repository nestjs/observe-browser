import { assetKind, pickAssets } from "./assets";
import { client } from "../client";
import {
  createHarness,
  ENDPOINT,
  start,
  stop,
  type Harness,
} from "../../../test/harness";
import type { WireAsset } from "../types";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

describe("assetKind", () => {
  it.each([
    ["/assets/index-3f9c2a.js", "script", false, "script"],
    ["/assets/chunk.mjs", "link", false, "script"], // modulepreload
    ["/gtag/js", "script", false, "script"],
    ["/assets/app.css", "link", true, "css"],
    ["/css2", "link", true, "css"], // fonts.googleapis.com/css2?family=…
    ["/manifest.webmanifest", "link", false, "other"],
    ["/fonts/inter.woff2", "css", false, "font"], // loaded by a stylesheet
    ["/img/bg", "css", false, "other"],
    ["/img/hero.AVIF", "img", false, "img"],
    ["/img/logo.svg", "css", false, "img"],
    ["/photo", "img", false, "img"],
    ["/i/sprite", "image", false, "img"], // SVG <image>
    ["/v/intro.mp4", "other", false, "media"],
    ["/stream", "video", false, "media"],
    ["/embed", "iframe", false, "other"],
  ])("%s from %s (blocking: %s) is %s", (path, initiator, blocking, kind) => {
    expect(assetKind(path, initiator, blocking)).toBe(kind);
  });
});

describe("pickAssets", () => {
  const a = (n: string, d: number, rb?: 1): WireAsset => ({
    n,
    k: "script",
    so: 0,
    d,
    ...(rb && { rb }),
  });

  it("keeps every render-blocking asset, then the slowest", () => {
    const list = [
      a("fast-blocking", 5, 1),
      a("slow", 900),
      a("mid", 300),
      a("blocking", 60, 1),
      a("slower", 950),
    ];

    expect(pickAssets(list, 4).map((x) => x.n)).toEqual([
      "blocking",
      "fast-blocking",
      "slower",
      "slow",
    ]);
  });

  it("keeps the slowest blocking ones when they alone pass the cap", () => {
    const list = Array.from({ length: 25 }, (_, i) => a(`b${i}`, i, 1));
    const picked = pickAssets([...list, a("slow", 5000)], 20);

    expect(picked).toHaveLength(20);
    expect(picked.every((x) => x.rb === 1)).toBe(true);

    expect(picked.map((x) => x.d)).toEqual(
      Array.from({ length: 20 }, (_, i) => 24 - i),
    );
  });
});

/** Stands in for the browser's PerformanceObserver: tests hand it entries. */
class FakeObserver {
  static last: FakeObserver | undefined;
  options: PerformanceObserverInit | undefined;
  disconnected = false;
  constructor(readonly callback: PerformanceObserverCallback) {
    FakeObserver.last = this;
  }
  observe(options: PerformanceObserverInit) {
    this.options = options;
  }
  disconnect() {
    this.disconnected = true;
  }
  emit(
    ...entries: Partial<
      PerformanceResourceTiming & { renderBlockingStatus: string }
    >[]
  ) {
    this.callback({ getEntries: () => entries } as never, this as never);
  }
}

/** A Resource Timing entry: `start` and `duration` in ms. */
const res = (
  name: string,
  start: number,
  duration: number,
  extra: Record<string, unknown> = {},
) => ({
  name,
  entryType: "resource",
  initiatorType: "script",
  startTime: start,
  responseEnd: start + duration,
  transferSize: 0,
  renderBlockingStatus: "non-blocking",
  ...extra,
});

describe("views[].a", () => {
  let h: Harness;

  const emit = (...entries: Parameters<FakeObserver["emit"]>) =>
    FakeObserver.last!.emit(...entries);

  beforeEach(() => {
    h = createHarness();
    FakeObserver.last = undefined;
    vi.stubGlobal("PerformanceObserver", FakeObserver);
  });

  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
  });

  it("observes buffered resource entries and stops on teardown", () => {
    start();

    expect(FakeObserver.last!.options).toEqual({
      type: "resource",
      buffered: true,
    });

    stop();
    expect(FakeObserver.last!.disconnected).toBe(true);
  });

  it("sends a resource's URL, kind, start, duration, size and blocking", () => {
    start();

    emit(
      res(
        "https://reviews.trustbadge.io/widget.js?shop=12&token=abc",
        120,
        268.4,
        { transferSize: 48213 },
      ),
      res("http://localhost:3000/assets/app-3f9c2a.css?v=2", 10, 30, {
        initiatorType: "link",
        renderBlockingStatus: "blocking",
      }),
      res("http://localhost:3000/img/hero.avif;jsessionid=S1", 400, 900, {
        initiatorType: "img",
      }),
    );

    h.hide();

    expect(h.views()[0].a).toEqual([
      { n: "/assets/app-3f9c2a.css", k: "css", so: 10, d: 30, rb: 1 },
      {
        n: "https://reviews.trustbadge.io/widget.js",
        k: "script",
        so: 120,
        d: 268,
        sz: 48213,
      },
      {
        n: "/img/hero.avif;jsessionid=%5BREDACTED%5D",
        k: "img",
        so: 400,
        d: 900,
      },
    ]);
  });

  it("leaves out requests, its own endpoint, ignoreUrls, other schemes and quick loads", () => {
    start({ ignoreUrls: [/tracker\.example/] });

    emit(
      res("http://localhost:3000/api/orders", 0, 500, {
        initiatorType: "fetch",
      }),
      res("http://localhost:3000/api/legacy", 0, 500, {
        initiatorType: "xmlhttprequest",
      }),
      res("https://collect.example/b", 0, 500, { initiatorType: "beacon" }),
      res(`${ENDPOINT}/browser/v1/pk_x`, 0, 500, { initiatorType: "other" }),
      res("https://tracker.example/pixel.gif", 0, 500, {
        initiatorType: "img",
      }),
      res("chrome-extension://abc/inject.js", 0, 500),
      res("http://localhost:3000/quick.js", 0, 49),
      res("http://localhost:3000/kept.js", 0, 50),
    );

    h.hide();
    expect(h.views()[0].a!.map((x) => x.n)).toEqual(["/kept.js"]);
  });

  it("keeps every render-blocking resource and the slowest of the rest, 20 in all, in start order", () => {
    start();

    emit(
      res("http://localhost:3000/tiny.css", 1, 2, {
        initiatorType: "link",
        renderBlockingStatus: "blocking",
      }),
    );

    for (let i = 0; i < 150; i++)
      emit(
        res(`http://localhost:3000/img/${i}.png`, 1000 + i, 50 + i, {
          initiatorType: "img",
        }),
      );

    h.hide();

    const a = h.views()[0].a!;

    expect(a).toHaveLength(20);
    expect(a[0]).toMatchObject({ n: "/tiny.css", rb: 1 });

    // The 19 slowest images (131…149), by when they started.
    expect(a.slice(1).map((x) => x.n)).toEqual(
      Array.from({ length: 19 }, (_, i) => `/img/${131 + i}.png`),
    );
  });

  it("takes a lower max and its own minimum duration", () => {
    start({ assets: { max: 2, minDurationMs: 300 } });

    emit(
      res("http://localhost:3000/a.js", 0, 299),
      res("http://localhost:3000/b.js", 1, 300),
      res("http://localhost:3000/c.js", 2, 400),
      res("http://localhost:3000/d.js", 3, 500),
    );

    h.hide();
    expect(h.views()[0].a!.map((x) => x.n)).toEqual(["/c.js", "/d.js"]);

    stop();
    h = createHarness();
    start({ assets: { max: 99 } });

    for (let i = 0; i < 30; i++)
      emit(res(`http://localhost:3000/${i}.js`, i, 100));

    h.hide();
    expect(h.views()[0].a).toHaveLength(20);
  });

  it("gives a load view what started before its load event ended", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { type: "navigate", loadEventEnd: 1500 } as unknown as PerformanceEntry,
    ]);

    start();

    emit(
      res("http://localhost:3000/early.js", 1400, 600),
      res("http://localhost:3000/lazy.png", 1600, 400, {
        initiatorType: "img",
      }),
    );

    h.hide();

    expect(h.views()[0]).toMatchObject({
      ld: 1500,
      a: [{ n: "/early.js", so: 1400, d: 600 }],
    });
  });

  it("gives an SPA view what started while it ran, from its own start", async () => {
    start();
    await h.advance(2000);
    history.pushState(null, "", "/orders/1");

    // Each entry arrives as its resource finishes.
    emit(res("http://localhost:3000/load.js", 1900, 100)); // the load view's
    await h.advance(500);
    emit(res("http://localhost:3000/route-orders.js", 2010, 400));
    await h.advance(2500); // the 5 s flush sends the load view
    history.pushState(null, "", "/orders/2");

    emit(
      res("http://localhost:3000/chart.js", 4000, 1200), // started on /orders/1, reported after it
      res("http://localhost:3000/next.js", 5100, 100),
    );

    h.hide();
    expect(h.posts.map((p) => p.body.views.map((v) => v.rt))).toEqual([["/"]]);

    expect(h.views().map((v) => v.a)).toEqual([
      [{ n: "/load.js", k: "script", so: 1900, d: 100 }],
      [
        { n: "/route-orders.js", k: "script", so: 10, d: 400 },
        { n: "/chart.js", k: "script", so: 2000, d: 1200 },
      ],
      [{ n: "/next.js", k: "script", so: 100, d: 100 }],
    ]);
  });

  it("drops what arrives for a view already sent, and observes nothing when off", async () => {
    start();
    history.pushState(null, "", "/b");
    h.hide();
    emit(res("http://localhost:3000/late.js", 0, 500));
    history.pushState(null, "", "/c");
    h.hide();
    expect(h.views().flatMap((v) => v.a ?? [])).toEqual([]);

    stop();
    h = createHarness();
    FakeObserver.last = undefined;
    start({ assets: false });
    expect(FakeObserver.last).toBeUndefined();
  });

  it("holds assets while consent is pending, like the views they belong to", async () => {
    start({ consent: "pending" });
    emit(res("http://localhost:3000/held.js", 0, 500));
    client.consent(true);
    h.hide();

    expect(h.views()[0].a).toEqual([
      { n: "/held.js", k: "script", so: 0, d: 500 },
    ]);
  });

  it("starts without a PerformanceObserver", () => {
    vi.stubGlobal("PerformanceObserver", undefined);
    expect(() => start()).not.toThrow();
    h.hide();
    expect(h.views()[0]).not.toHaveProperty("a");
  });
});
