/**
 * 11. Custom spans, crash entries and viewSampleRate.
 * Custom spans travel in the beacon's own `spans`, apart from their view:
 * each names the view it started in, its route then and its own start, so
 * one that outlives its view goes in a later beacon. A page load's first
 * unhandled error sends one crash entry for the load, whatever samples the
 * errors. viewSampleRate leaves views out - their spans and their requests'
 * sampled flag with them - but not their errors.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, until, type Run } from "../harness/fixture";

const SPAN_ID = /^[0-9a-f]{16}$/;
const uncaught = (t: Run) => until("the uncaught error", () => t.eval<boolean>(`e2e.seen.some((s) => s.kind === "error")`));

forEachBrowser("custom spans and crashes", (b) => {
  it("sends nested, tagged and failing spans with their view's id and route, in the beacon's own spans", async () => {
    const t = await start(b);
    await t.open("/checkout?step=2");
    const before = Date.now();
    await t.tap("spans");
    await t.marked("spans done");
    const viewId = await t.traceId();
    await t.flush();
    const spans = await t.collector.waitFor("four spans", () => t.collector.spans().length >= 4 && t.collector.spans());
    // In the order they ended.
    expect(spans.map((s) => s.n)).toEqual(["price cart", "apply coupon", "render checkout", "load recommendations"]);
    const by = (n: string) => spans.find((s) => s.n === n)!;
    const render = by("render checkout");
    for (const s of spans) {
      expect(s).toMatchObject({ vid: viewId, rt: "/checkout" });
      expect(s.s).toMatch(SPAN_ID);
      expect(Date.parse(s.at)).toBeGreaterThanOrEqual(before - 50);
      expect(Date.parse(s.at)).toBeLessThanOrEqual(Date.now());
    }
    expect(new Set(spans.map((s) => s.s)).size).toBe(4);
    expect(render).toMatchObject({ op: "ui.render", tg: { "cart.size": 3, coupon: "SPRING", express: true } });
    expect(render).not.toHaveProperty("pa");
    expect(render).not.toHaveProperty("f");
    expect(by("price cart")).toMatchObject({ pa: render.s, op: "cart", tg: { items: 3 } });
    expect(by("price cart").d).toBeGreaterThanOrEqual(5);
    // The engine's own TypeError, thrown in the span's callback: failed, with its class.
    expect(by("apply coupon")).toMatchObject({ pa: render.s, f: 1, fc: "TypeError" });
    expect(by("load recommendations")).toMatchObject({ op: "http" });
    expect(by("load recommendations").d).toBeGreaterThanOrEqual(40);
    // The children run inside their parent.
    for (const child of [by("price cart"), by("apply coupon")]) {
      expect(child.so).toBeGreaterThanOrEqual(render.so);
      expect(child.so + child.d).toBeLessThanOrEqual(render.so + render.d + 1);
    }
    expect(await t.eval<string[]>(`e2e.seen.map((s) => s.kind)`)).toEqual(["span"]);

    // The view keeps its requests, and no custom span.
    await t.leave();
    const view = await t.collector.waitFor("the view", () => t.collector.views()[0]);
    expect(view.t!.map((s) => s.n)).toEqual(["GET /api/boot", "GET /api/recommendations"]);
  });

  it("sends a span that outlives its view in a later beacon, under that view", async () => {
    const t = await start(b);
    await t.open("/cart");
    const cartId = await t.traceId();
    await t.eval(`window.__pay = e2e.observe.startSpan("pay", { tags: { express: true } })`);
    await t.eval(`e2e.navigate("/orders/8812")`);
    await until("the cart view sent", async () => {
      await t.flush();
      return t.collector.views().some((v) => v.id === cartId);
    });
    await t.eval(`window.__pay.end(); window.__pay.end()`);
    await t.flush();
    await t.collector.waitFor("the span", () => t.collector.spans().length);
    expect(t.collector.spans()).toEqual([expect.objectContaining({ n: "pay", vid: cartId, rt: "/cart", tg: { express: true } })]);
    const beacons = t.collector.accepted();
    const viewIn = beacons.findIndex((x) => x.views.some((v) => v.id === cartId));
    expect(beacons.findIndex((x) => x.spans.length)).toBeGreaterThan(viewIn);
  });

  it("sends one crash entry for a page load with unhandled errors, under the load's id from its later view, before errorSampleRate", async () => {
    const t = await start(b, { options: { errorSampleRate: 0 } });
    await t.open("/");
    const loadId = await t.traceId();
    // On the load's second view: a crash of the load all the same.
    await t.tap("navigate");
    await t.tap("throw");
    await uncaught(t);
    await t.tap("reject");
    await until("the rejection", () => t.eval<boolean>(`e2e.seen.some((s) => s.kind === "rejection")`));
    await t.flush();
    await t.collector.waitFor("the crash entry", () => t.collector.crashes().length);
    await t.leave();
    const views = await t.collector.waitFor("both views", () => t.collector.views().length >= 2 && t.collector.views());
    // No error was sampled in, yet the load counted, once.
    expect(t.collector.errors()).toEqual([]);
    expect(views.map((v) => v.nav)).toEqual(["load", "push"]);
    const [crash] = t.collector.crashes();
    expect(t.collector.crashes()).toEqual([{ lid: loadId, at: expect.any(String) }]);
    // At its load view's start (frozen when queued: within the clock's correction of it).
    expect(Math.abs(Date.parse(crash.at) - Date.parse(views[0].at))).toBeLessThanOrEqual(5);
  });

  // No pushState before the reload here: Playwright's WebKit crashes the page
  // on pushState, reload, then goto (a page without the SDK too, 11-29).
  it("sends a crash entry for each page load: a reload is a new one", async () => {
    const t = await start(b);
    await t.open("/");
    const loadId = await t.traceId();
    await t.tap("throw");
    await uncaught(t);
    await t.flush();
    await t.collector.waitFor("the crash entry", () => t.collector.crashes().length);
    await t.reload();
    const reloadId = await t.traceId();
    await t.tap("throw");
    await uncaught(t);
    await t.tap("throw");
    await t.flush();
    await t.collector.waitFor("the reload's crash entry", () => t.collector.crashes().length >= 2);
    await t.leave();
    const views = await t.collector.waitFor("both loads", () => t.collector.views().length >= 2 && t.collector.views());
    // A new document either way: Chrome reports Playwright's reload as one, Firefox and WebKit as a load.
    expect(["load", "reload"]).toContain(views[1].nav);
    expect(t.collector.crashes().map((c) => c.lid)).toEqual([loadId, reloadId]);
    expect(t.collector.errors().length).toBeGreaterThanOrEqual(2);
  });

  it("leaves out the views viewSampleRate says, with their spans and their requests' sampled flag, but not their errors", async () => {
    const t = await start(b, {
      script: `window.__E2E__.options.viewSampleRate = (view) => (view.route.startsWith("/admin") ? 0 : 1);`,
    });
    await t.open("/");
    await t.eval(`e2e.navigate("/admin/users")`);
    const adminId = await t.traceId();
    await t.requests([{ via: "fetch", url: `${t.api}/api/admin/users` }]);
    await t.eval(`e2e.observe.startSpan("admin table").end()`);
    await t.tap("capture");
    await t.eval(`e2e.navigate("/orders/1")`);
    await t.requests([{ via: "fetch", url: `${t.api}/api/orders/1` }]);
    await t.eval(`e2e.observe.startSpan("order page").end()`);
    await t.flush();
    await t.leave();
    await t.collector.waitFor("the two recorded views", () => t.collector.views().length >= 2);
    expect(t.collector.views().map((v) => v.rt)).toEqual(["/", "/orders/:id"]);
    expect(t.collector.spans().map((s) => s.n)).toEqual(["order page"]);
    expect(t.collector.errors().map((e) => e.vid)).toEqual([adminId]);
    const flags = (path: string) => t.backend.api().find((h) => h.path === path)!.traceparent!.slice(-2);
    expect(flags("/api/admin/users")).toBe("00");
    expect(flags("/api/orders/1")).toBe("01");
  });
});
