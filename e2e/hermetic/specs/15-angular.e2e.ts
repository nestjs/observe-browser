/**
 * 15. Angular: `provideObserve()` on the Angular router, across a link, back
 * to a page that fetches as it mounts, and the wildcard route. On `angular`
 * the SDK starts before the Router exists, so the SDK's popstate listener
 * comes first. On `angular-early` an initializer of the app's own reads the
 * Router first, which should register the router's listener first (the
 * order itself isn't checked). Angular's router still
 * handles a popstate a task later (a `setTimeout`), after the SDK's listener
 * has started the restored view. So both pass on a core without the
 * back/forward fix too; `angular-early` would catch Angular handling it
 * sooner. Either way, each view has its own name and its own request.
 *
 * `angular-zone` is the same application on zone.js, where a timer or a
 * listener registered inside Angular's zone turns it - a change detection
 * each time - and an interval there keeps the application from ever being
 * stable. The SDK registers its own outside: the application is stable once
 * loaded, and stays so through the SDK's flush timer, key presses and clicks.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, until, type Run } from "../harness/fixture";

/** The view after `from`, once the SDK has started it. */
const nextView = (t: Run, from: string) =>
  until("the next view", async () => {
    const id = await t.traceId();
    return id !== from && id;
  });

forEachBrowser("Angular", (b) => {
  it("angular-zone: on zone.js the application is stable once loaded, and the SDK's timer and listeners turn the zone no further", async () => {
    const t = await start(b);
    await t.open("/angular-zone/orders/8812");
    await t.page.waitForSelector('#order[data-status^="loaded"]');
    expect(await t.eval("e2e.zone"), "zone.js is on the page").toBe("function");
    // With the SDK's 5 s interval inside Angular's zone it would never be.
    await until("the application to be stable", () => t.eval<boolean>("e2e.stable.at(-1) === true"));
    const state = () => t.eval<{ stable: number; turns: number }>("({ stable: e2e.stable.length, turns: e2e.turns.count })");
    const before = await state();
    // Past a flush of the SDK's timer, then keys and a click where Angular
    // listens for nothing: all of it the SDK hears, none of it Angular's zone.
    await t.page.waitForTimeout(5600);
    await t.page.keyboard.type("observe");
    await t.page.mouse.click(2, 2);
    await t.page.waitForTimeout(300);
    expect(await state()).toEqual(before);
    // And the SDK did hear and send: the load view is at the collector.
    await t.flush();
    await t.leave();
    const views = await t.collector.waitFor("the view", () => (t.collector.views().length ? t.collector.views() : undefined));
    expect(views[0]).toMatchObject({ nav: "load", rt: "/angular-zone/orders/:orderId" });
  });

  for (const page of ["angular", "angular-early", "angular-zone"] as const) {
    const base = `/${page}`;

    it(`${page}: names each view by its route template across a link, back and the wildcard, each with its own request`, async () => {
      const t = await start(b);
      await t.open(`${base}/orders/8812`);
      await t.page.waitForSelector('#order[data-status^="loaded"]');
      const loadId = await t.traceId();
      await t.page.click("#to-product");
      await t.page.waitForSelector("#product");
      const productId = await t.traceId();
      // Back to the order page, which fetches as it mounts. (Not forward:
      // Playwright's WebKit crashes on leaving a page after any forward
      // traversal, SDK or none.)
      await t.eval("history.back()");
      await t.page.waitForSelector('#order[data-status^="loaded"]');
      const backId = await nextView(t, productId);
      await t.page.click("#to-missing");
      await t.page.waitForSelector("#not-found");
      const missingId = await t.traceId();
      await t.flush();
      await t.leave();

      const views = await t.collector.waitFor("four views", () => t.collector.views().length >= 4 && t.collector.views());
      // `:orderId` where a fold says `:id`, `:slug` where a fold keeps the
      // slug, and each view by its own name.
      expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
        ["load", `${base}/orders/:orderId`, `${base}/orders/8812`],
        ["push", `${base}/products/:slug`, `${base}/products/blue-widget`],
        ["back", `${base}/orders/:orderId`, `${base}/orders/8812`],
        ["push", `${base}/:splat*`, `${base}/no/such/page`],
      ]);
      expect(views.map((v) => v.id)).toEqual([loadId, productId, backId, missingId]);
      // Each order view has its own fetch, under its own trace.
      expect(views.map((v) => (v.t || []).map((s) => s.n))).toEqual([["GET /api/orders/:id"], [], ["GET /api/orders/:id"], []]);
      const parents = [views[0], views[2]].map((v) => `00-${v.id.replace(/-/g, "")}-${v.t![0].s}-01`);
      expect(t.backend.api().map((hit) => hit.traceparent)).toEqual(parents);
    });
  }
});
