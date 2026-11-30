/**
 * 16. A tab that is hidden and comes back. The view open when the tab is
 * hidden is sent then, once. What the page does after the user returns - a
 * request, an error - is recorded in a `back` view of the same route, which
 * starts when the page was shown again; a return with nothing after it
 * starts none.
 *
 * The tab is "hidden" as the page sees it: `document.visibilityState` and a
 * `visibilitychange` event, which is what the SDK and web-vitals listen for.
 * A headless browser's tab cannot really be switched away from.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, type Run } from "../harness/fixture";

const visibility = (t: Run, state: "hidden" | "visible") =>
  t.eval(`(() => {
    Object.defineProperty(document, "visibilityState", { value: ${JSON.stringify(state)}, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  })()`);

forEachBrowser("a tab hidden and shown again", (b) => {
  it("records what happens after the return in a back view of the same route", async () => {
    const t = await start(b);
    await t.open("/orders/8812");
    await t.requests([{ via: "fetch", url: "/api/orders/1" }]);
    await visibility(t, "hidden");
    const [first] = await t.collector.waitFor("the view sent as the tab was hidden", () => (t.collector.views().length ? t.collector.views() : undefined));
    expect(first.t!.map((s) => s.n)).toContain("GET /api/orders/:id");

    // Shown again, and hidden again, with nothing happening: no view of its own.
    await visibility(t, "visible");
    await visibility(t, "hidden");
    await visibility(t, "visible");
    expect(t.collector.views()).toHaveLength(1);

    const traceBefore = await t.traceId();
    await t.requests([{ via: "fetch", url: "/api/orders/2" }]);
    await t.eval(`e2e.observe.captureError(new Error("after the return"))`);
    // The request started a view of its own: another trace.
    expect(await t.traceId()).not.toBe(traceBefore);
    await t.leave();

    const views = await t.collector.waitFor("the view of the return", () => (t.collector.views().length > 1 ? t.collector.views() : undefined));
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      [first.nav, "/orders/:id", "/orders/8812"],
      ["back", "/orders/:id", "/orders/8812"],
    ]);
    expect(views[1].t!.map((s) => s.n)).toEqual(["GET /api/orders/:id"]);
    expect(views[1].id).not.toBe(first.id);
    // It began when the page was shown again, after the first view's start.
    expect(Date.parse(views[1].at)).toBeGreaterThan(Date.parse(first.at));
    const [error] = t.collector.errors();
    expect([error.msg, error.vid, error.rt]).toEqual(["after the return", views[1].id, "/orders/:id"]);
    expect(views[1].ec).toBe(1);
  });
});
