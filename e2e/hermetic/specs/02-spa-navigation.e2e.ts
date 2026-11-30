/**
 * 2. SPA navigation: a new view per route change, named by its template -
 * folded from the path on a plain page, the router's own with the React
 * adapter - and a nav breadcrumb between the two.
 */
import { expect, it } from "vitest";
import { forEachBrowser, mintedAt, start, until } from "../harness/fixture";
import { UUIDV7 } from "../harness/validate";

forEachBrowser("SPA navigation", (b) => {
  it("starts a view on pushState and on back, each with its id, template and nav breadcrumb", async () => {
    const t = await start(b);
    await t.open("/");
    const loadId = await t.traceId();
    await t.tap("navigate"); // pushState("/orders/8812"), from a real click
    const pushId = await t.traceId();
    expect(pushId).not.toBe(loadId);
    expect(mintedAt(pushId)).toBeGreaterThan(mintedAt(loadId));
    // The new view's own request: its span, and its load ("route settle":
    // its requests have ended and none started for 100 ms - so stay that long).
    await t.requests([{ via: "fetch", url: "/api/orders/8812?ms=200" }]);
    await t.page.waitForFunction("performance.now() - e2e.marks.settled >= 150");
    await t.eval("history.back()");
    const backId = await until("the back view", async () => {
      const id = await t.traceId();
      return id !== pushId && id;
    });
    await t.tap("capture");
    await t.flush();
    await t.leave();

    const views = await t.collector.waitFor("three views", () => t.collector.views().length >= 3 && t.collector.views());
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/"],
      ["push", "/orders/:id", "/orders/8812"],
      ["back", "/", "/"],
    ]);
    expect(views.map((v) => v.id)).toEqual([loadId, pushId, backId]);
    for (const v of views) expect(v.id).toMatch(UUIDV7);
    const [load, push, back] = views;
    expect(Date.parse(push.at)).toBeGreaterThan(Date.parse(load.at));
    expect(Date.parse(back.at)).toBeGreaterThan(Date.parse(push.at));

    // The push view's request is on the push view, under its trace.
    expect(push.t).toEqual([expect.objectContaining({ n: "GET /api/orders/:id", sc: 200, p: 1 })]);
    expect(push.t![0].d).toBeGreaterThanOrEqual(200);
    const hit = t.pageServer.api().find((h) => h.path === "/api/orders/8812")!;
    expect(hit.traceparent).toBe(`00-${pushId.replace(/-/g, "")}-${push.t![0].s}-01`);
    expect(push.ld).toBeGreaterThanOrEqual(200);
    expect(push.fm).toBeGreaterThanOrEqual(200);
    // Chrome reports the click's soft navigation itself: its own paints, on the view it started.
    if (!b.caps.softNavigation) expect(push.vit ?? {}).toEqual({});

    const [error] = t.collector.errors();
    expect(error).toMatchObject({ vid: backId, rt: "/", h: true });
    expect(error.bc!.map((c) => [c.k, c.m])).toEqual([
      ["fetch", "GET /api/boot"],
      ["click", "button#navigate.btn"],
      ["nav", "/ → /orders/:id"],
      ["fetch", "GET /api/orders/8812"],
      ["nav", "/orders/:id → /"],
      ["click", "button#capture.btn"],
    ]);
    expect(back.ec).toBe(1);
    expect(load.ec).toBeUndefined();
  });

  it("names React Router views by their route templates", async () => {
    const t = await start(b);
    await t.open("/react");
    const loadId = await t.traceId();
    await t.page.click("#to-order");
    await t.page.waitForSelector('#order[data-status^="loaded"]');
    const orderId = await t.traceId();
    await t.page.click("#to-product");
    await t.page.waitForSelector("#product");
    const productId = await t.traceId();
    await t.eval(`e2e.observe.captureError(new Error("after two navigations"))`);
    await t.flush();
    await t.leave();

    const views = await t.collector.waitFor("three views", () => t.collector.views().length >= 3 && t.collector.views());
    // `:orderId` where a fold says `:id`, `:slug` where a fold leaves the slug.
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/react", "/react"],
      ["push", "/react/orders/:orderId", "/react/orders/8812"],
      ["push", "/react/products/:slug", "/react/products/blue-widget"],
    ]);
    expect(views.map((v) => v.id)).toEqual([loadId, orderId, productId]);
    const [, order] = views;
    // The order page's own fetch (in an effect, after the route committed) is the order view's.
    expect(order.t).toEqual([expect.objectContaining({ n: "GET /api/orders/:id", sc: 200, p: 1, h: new URL(t.api).host })]);
    expect(t.backend.api()[0].traceparent).toBe(`00-${orderId.replace(/-/g, "")}-${order.t![0].s}-01`);

    const [error] = t.collector.errors();
    expect(error).toMatchObject({ vid: productId, rt: "/react/products/:slug" });
    expect(error.bc!.map((c) => [c.k, c.m])).toEqual([
      ["click", "a#to-order.nav-link"],
      ["nav", "/react → /react/orders/:orderId"],
      ["fetch", "GET /api/orders/8812"],
      ["click", "a#to-product.nav-link"],
      ["nav", "/react/orders/:orderId → /react/products/:slug"],
    ]);
  });
});
