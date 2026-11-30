import { client } from "../client";
import {
  createHarness,
  ENDPOINT,
  json,
  mintedAt,
  start,
  stop,
  UUIDV7,
  type Harness,
} from "../../../test/harness";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

/** Page requests stay in flight until the test resolves them, in call order. */
function answerWhenTold(): ((r: Response) => void)[] {
  const pending: ((r: Response) => void)[] = [];

  globalThis.fetch = vi.fn((input: RequestInfo | URL) =>
    String(input).startsWith(ENDPOINT)
      ? Promise.resolve(json({ ok: true }))
      : new Promise<Response>((resolve) => pending.push(resolve)),
  ) as typeof fetch;

  return pending;
}

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => stop());

describe("spans and views", () => {
  it("leaves a path's ;parameters out of span names and view routes, and masks them elsewhere", async () => {
    start();
    history.pushState(null, "", "/cart;jsessionid=S3SS10N");
    await fetch("/api/orders/8812;jsessionid=S3SS10N?token=t");
    client.captureError(new Error("x"));
    h.hide();

    const [, cart] = h.views();

    expect(cart.rt).toBe("/cart");
    expect(cart.url).toBe("/cart;jsessionid=%5BREDACTED%5D");
    expect(cart.t![0].n).toBe("GET /api/orders/:id");

    expect(h.errors()[0].bc!.map((b) => b.m)).toEqual([
      "/ → /cart",
      "GET /api/orders/8812;jsessionid=%5BREDACTED%5D",
    ]);

    expect(JSON.stringify([h.views(), h.errors()])).not.toContain("S3SS10N");
  });

  it("caps spans at 50 per view and folds ids out of names", async () => {
    start();

    for (let i = 0; i < 60; i++)
      await fetch(
        `/api/items/${i}/0192f3a1-7c4e-7b21-9a3d-5f0e2c8b1a44/5f0e2c8b1a440001`,
      );

    h.hide();

    const spans = h.views()[0].t!;

    expect(spans).toHaveLength(50);

    expect(new Set(spans.map((s) => s.n))).toEqual(
      new Set(["GET /api/items/:id/:id/:id"]),
    );
  });

  it("reports fetch-wait as the union of in-flight intervals", async () => {
    const pending = answerWhenTold();

    start();

    const a = fetch("/a"); // 0 → 300

    await h.advance(100);

    const b = fetch("/b"); // 100 → 200, inside a

    await h.advance(100);
    pending[1](new Response(""));
    await h.advance(100);
    pending[0](new Response(""));
    await h.advance(200);

    const c = fetch("/c"); // 500 → 550

    await h.advance(50);
    pending[2](new Response(""));
    await Promise.all([a, b, c]);
    h.hide();
    expect(h.views()[0].fm).toBe(350);

    expect(h.views()[0].t!.map((s) => [s.so, s.d])).toEqual([
      [100, 100],
      [0, 300],
      [500, 50],
    ]);
  });

  it("keeps fetch-wait exact past many pauses in a view's traffic, and up to the view's end", async () => {
    const pending = answerWhenTold();

    start();

    // 100 requests of 10 ms, 10 ms apart: as many stretches.
    for (let i = 0; i < 100; i++) {
      const done = fetch(`/poll/${i}`);

      await h.advance(10);
      pending[i](new Response(""));
      await done;
      await h.advance(10);
    }

    // And one still in flight when the view is left 40 ms later.
    void fetch("/slow");
    await h.advance(40);
    history.pushState(null, "", "/next");
    await h.advance(100);
    pending[100](new Response(""));
    h.hide();
    expect(h.views()[0].fm).toBe(1040);
  });

  it("starts a view on a path change only", async () => {
    start();
    history.replaceState(null, "", "/?tab=2");
    history.pushState(null, "", "/#section");
    history.pushState(null, "", "/orders/12?ref=mail");
    history.replaceState(null, "", "/orders/12?ref=none");
    history.replaceState(null, "", "/login");
    History.prototype.replaceState.call(history, null, "", "/orders/12");
    window.dispatchEvent(new PopStateEvent("popstate"));
    h.hide();

    expect(h.views().map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/"],
      ["push", "/orders/:id", "/orders/12?ref=mail"],
      ["replace", "/login", "/login"],
      ["back", "/orders/:id", "/orders/12"],
    ]);
  });

  it("follows a hash router's routes", () => {
    start();
    history.pushState(null, "", "/#/orders/12");
    h.hide();

    expect(h.views()[1]).toMatchObject({
      rt: "/orders/:id",
      url: "/#/orders/12",
    });
  });

  it("masks sensitive query values in view URLs", () => {
    start();
    history.pushState(null, "", "/reset?token=abc123&page=2#access_token=xyz");
    h.hide();

    expect(h.views()[1].url).toBe(
      "/reset?token=%5BREDACTED%5D&page=2#access_token=%5BREDACTED%5D",
    );
  });

  it("setRoute names the current view without starting another", () => {
    start();
    history.pushState(null, "", "/orders/12");
    client.setRoute("/orders/[orderId]");
    h.hide();
    expect(h.views().map((v) => v.rt)).toEqual(["/", "/orders/[orderId]"]);
  });

  it("starts a back navigation's view before its popstate arrives, once the page names it or acts in it", async () => {
    // A router whose popstate listener came before the SDK's settles and
    // renders a back or forward navigation in between: the URL has moved
    // (past the patched methods), and the SDK's listener has not run.
    const traverse = (path: string) =>
      History.prototype.replaceState.call(history, null, "", path);

    start();
    traverse("/products/blue-widget");
    client.setRoute("/products/:slug"); // an adapter names it
    traverse("/orders/12");

    const done = fetch("/api/orders/12"); // a loader's request

    traverse("/orders/12/items");
    client.captureError(new Error("in a guard"));
    traverse("/cart");
    client.startSpan("render cart").end();

    // The SDK's own listener, when it runs, starts nothing more.
    window.dispatchEvent(new PopStateEvent("popstate"));
    await done;
    h.hide();

    const views = h.views();

    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/"],
      ["back", "/products/:slug", "/products/blue-widget"],
      ["back", "/orders/:id", "/orders/12"],
      ["back", "/orders/:id/items", "/orders/12/items"],
      ["back", "/cart", "/cart"],
    ]);

    expect(views[2].t).toEqual([
      expect.objectContaining({ n: "GET /api/orders/:id" }),
    ]);

    expect(h.errors().map((e) => e.vid)).toEqual([views[3].id]);

    expect(h.spans().map((s) => [s.n, s.vid])).toEqual([
      ["render cart", views[4].id],
    ]);
  });

  it("starts one view when a hook run as it starts makes a request, an error, a span or a route", async () => {
    start({
      viewSampleRate: () => {
        client.startSpan("in the sampler").end();
        return 1;
      },
      beforeBreadcrumb: (crumb) => {
        if (crumb.type == "nav") {
          client.captureError(new Error("in the crumb hook"));
          void fetch("/api/log");
          client.setRoute("/next/:page");
        }

        return crumb;
      },
    });

    history.pushState(null, "", "/next");
    await h.advance(10);
    h.hide();

    const views = h.views();

    expect(views.map((v) => [v.nav, v.rt])).toEqual([
      ["load", "/"],
      ["push", "/next/:page"],
    ]);

    const [, next] = views;

    expect(next.t).toEqual([expect.objectContaining({ n: "GET /api/log" })]);

    // Queued inside the nav crumb's hook: before that crumb is kept.
    expect(h.errors().map((e) => [e.vid, e.bc])).toEqual([
      [next.id, undefined],
    ]);

    expect(h.spans().map((s) => s.vid)).toEqual([views[0].id, next.id]);
  });

  it("measures a soft navigation's load as its requests settling", async () => {
    const pending = answerWhenTold();

    start();
    await h.advance(1000);
    history.pushState(null, "", "/orders/12");
    await h.advance(50);

    const done = fetch("/api/orders/12");

    await h.advance(250);
    pending[0](new Response(""));
    await done;
    await h.advance(1000);

    // A poll long after the route settled does not move it.
    const late = fetch("/api/poll");

    await h.advance(100);
    pending[1](new Response(""));
    await late;
    h.hide();
    expect(h.views()[1].ld).toBe(300);
  });

  it("keeps the load time of a view left after it settled, before the next check", async () => {
    const pending = answerWhenTold();

    start();
    await h.advance(1000);
    history.pushState(null, "", "/orders/12");
    await h.advance(50);

    const done = fetch("/api/orders/12");

    await h.advance(200);
    pending[0](new Response(""));
    await done;

    // Quiet for 110 ms: settled, though the next 100 ms check is still to come.
    await h.advance(110);
    history.pushState(null, "", "/next");

    // Left with a request still out: not settled, no load time.
    void fetch("/api/slow");
    history.pushState(null, "", "/again");
    h.hide();

    expect(
      h
        .views()
        .slice(1)
        .map((v) => [v.rt, v.ld]),
    ).toEqual([
      ["/orders/:id", 250],
      ["/next", undefined],
      ["/again", undefined],
    ]);
  });

  it("gives no load time to a view that loaded with no requests, whatever it fetches later", async () => {
    const pending = answerWhenTold();

    start();
    history.pushState(null, "", "/quiet");

    // No request in its first second: loaded, with nothing to time.
    await h.advance(2000);

    const late = fetch("/api/late");

    await h.advance(200);
    pending[0](new Response(""));
    await late;
    await h.advance(500);
    history.pushState(null, "", "/next");
    h.hide();

    expect(h.views().map((v) => [v.rt, v.ld])).toContainEqual([
      "/quiet",
      undefined,
    ]);
  });

  it("reads the load view's type and load time from navigation timing", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { type: "reload", loadEventEnd: 1234.4 } as unknown as PerformanceEntry,
    ]);

    start();
    h.hide();
    expect(h.views()[0]).toMatchObject({ nav: "reload", ld: 1234 });
  });

  it("starts a view on a bfcache restore", () => {
    start();

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );

    h.hide();
    expect(h.views().map((v) => v.nav)).toEqual(["load", "back"]);
  });

  it("mints UUIDv7 view ids at the view's start, on the wall clock", async () => {
    const startedAt = Date.now();

    start();

    const first = client.currentTraceId()!;

    await h.advance(2000);
    history.pushState(null, "", "/second");

    const second = client.currentTraceId()!;

    expect(first).toMatch(UUIDV7);
    expect(second).toMatch(UUIDV7);
    expect(Math.abs(mintedAt(first) - startedAt)).toBeLessThan(2);
    expect(Math.abs(mintedAt(second) - (startedAt + 2000))).toBeLessThan(2);
  });
});
