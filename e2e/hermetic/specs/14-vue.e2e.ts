/**
 * 14. Vue: the `/vue` plugin on vue-router, on both majors an app may have:
 * the same page as `vue` on vue-router 4, and as `vue-router-5` on 5. Views
 * named by their route templates across links, back and the catch-all, the
 * first navigation included. The router's popstate listener comes before
 * the SDK's, so it settles and renders a back or forward navigation first:
 * the restored page's own request still lands on its own view. And what a
 * component throws is reported once, unhandled, tagged with the component
 * and where in Vue it was thrown, the app's own `errorHandler` still called.
 */
import { expect, it } from "vitest";
import { bundleOf, forEachBrowser, start, until, vueRouterOf, type Run } from "../harness/fixture";

/** A frame's function: V8 names a method call by its receiver too. */
const fnOf = (f: { fn: string }) => f.fn.replace(/^[A-Z]\w*\./, "");

type Seen = { kind: string; message: string; info: string; component?: string };

/** The view after `from`, once the SDK has started it. */
const nextView = (t: Run, from: string) =>
  until("the next view", async () => {
    const id = await t.traceId();
    return id !== from && id;
  });

/** Each page, and the vue-router major it must have bundled. */
const PAGES = [
  ["vue", 4],
  ["vue-router-5", 5],
] as const;

forEachBrowser("Vue", (b) => {
  for (const [page, major] of PAGES) {
    const base = `/${page}`;

    it(`on vue-router ${major}: names views by their route templates, across links, back and the catch-all`, async () => {
      expect(vueRouterOf(page), "the vue-router this page bundled").toMatch(new RegExp(`^${major}\\.`));
      const t = await start(b);
      // The first navigation names the load view: a fold would say `:id`.
      await t.open(`${base}/orders/8812`);
      await t.page.waitForSelector('#order[data-status^="loaded"]');
      const loadId = await t.traceId();
      await t.page.click("#to-product");
      await t.page.waitForSelector("#product");
      const productId = await t.traceId();
      // Back to the order page, which fetches as it mounts: before the SDK's
      // popstate listener has run. (Not forward: Playwright's WebKit crashes
      // on leaving a page after any forward traversal, SDK or none.)
      await t.eval("history.back()");
      await t.page.waitForSelector('#order[data-status^="loaded"]');
      const backId = await nextView(t, productId);
      await t.page.click("#to-missing");
      await t.page.waitForSelector("#not-found");
      const missingId = await t.traceId();
      await t.eval(`e2e.observe.captureError(new Error("on the missing page"))`);
      await t.flush();
      await t.leave();

      const views = await t.collector.waitFor("four views", () => t.collector.views().length >= 4 && t.collector.views());
      // `:orderId` where a fold says `:id`, `:slug` where a fold keeps the
      // slug, and each view by its own name.
      expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
        ["load", `${base}/orders/:orderId`, `${base}/orders/8812`],
        ["push", `${base}/products/:slug`, `${base}/products/blue-widget`],
        ["back", `${base}/orders/:orderId`, `${base}/orders/8812`],
        ["push", `${base}/:pathMatch*`, `${base}/no/such/page`],
      ]);
      expect(views.map((v) => v.id)).toEqual([loadId, productId, backId, missingId]);
      // Each order view has its own fetch, under its own trace: the back
      // navigation's render made one too.
      expect(views.map((v) => (v.t || []).map((s) => s.n))).toEqual([["GET /api/orders/:id"], [], ["GET /api/orders/:id"], []]);
      const parents = [views[0], views[2]].map((v) => `00-${v.id.replace(/-/g, "")}-${v.t![0].s}-01`);
      expect(t.backend.api().map((hit) => hit.traceparent)).toEqual(parents);

      const [error] = t.collector.errors();
      expect(error).toMatchObject({ vid: missingId, rt: `${base}/:pathMatch*` });
      expect(error.bc!.map((c) => [c.k, c.m])).toEqual([
        ["fetch", "GET /api/orders/8812"],
        ["click", "a#to-product.nav-link"],
        ["nav", `${base}/orders/:orderId → ${base}/products/:slug`],
        ["nav", `${base}/products/:slug → ${base}/orders/:orderId`],
        ["fetch", "GET /api/orders/8812"],
        ["click", "a#to-missing.nav-link"],
        ["nav", `${base}/orders/:orderId → ${base}/:pathMatch*`],
      ]);
    });

    it(`on vue-router ${major}: reports what a component throws once, unhandled, tagged with the component and Vue's info, and calls the app's handler`, async () => {
      const t = await start(b);
      await t.open(`${base}/crash`);
      await t.page.click("#crash"); // PriceTag's render throws
      await t.page.click("#throw"); // a click handler throws
      await until("the app's own handler saw both", async () => (await t.eval<Seen[]>("e2e.seen")).length >= 2);
      const viewId = await t.traceId();
      const seen = await t.eval<Seen[]>("e2e.seen");
      await t.flush();
      await t.leave();
      await t.collector.waitFor("the view", () => t.collector.views().length >= 1);

      const errors = t.collector.errors();
      // A production build passes an error-reference link: the tag has Vue's words for it.
      expect(errors.map((e) => [e.cls, e.msg, e.h, e.vid, e.rt, e.tg])).toEqual([
        ["TypeError", seen[0].message, false, viewId, `${base}/crash`, { "vue.component": "PriceTag", "vue.info": "render function" }],
        ["RangeError", "in a click handler", false, viewId, `${base}/crash`, { "vue.component": "Crash", "vue.info": "native event handler" }],
      ]);
      // The render error's top frame is the line that threw, read from the engine's own stack.
      const [frame] = errors[0].fr!;
      expect(fnOf(frame)).toBe("priceText");
      const line = bundleOf(page).split("\n")[frame.l - 1] ?? "";
      expect(line, `line ${frame.l} of the bundle`).toContain("price.amount.toFixed(2)");
      expect(frame.c).toBeGreaterThanOrEqual(1);
      expect(frame.c).toBeLessThanOrEqual(line.length + 1);
      for (const f of errors[0].fr!) expect(errors[0].st).toContain(`${f.u}:${f.l}:${f.c}`);
      // The app's handler got what Vue gave it.
      expect(seen.map((s) => [s.kind, s.info, s.component])).toEqual([
        ["app", "https://vuejs.org/error-reference/#runtime-1", "PriceTag"],
        ["app", "https://vuejs.org/error-reference/#runtime-5", "Crash"],
      ]);
      expect(t.collector.views().find((v) => v.id === viewId)!.ec).toBe(2);
    });
  }
});
