/**
 * 14. The router adapters beyond React Router's data routers, each in an
 * app wired as its docs say: React Router framework mode (a real
 * `react-router build`, SPA mode, `HydratedRouter`), React Router's
 * declarative `<BrowserRouter>` with this package's `Routes`, and TanStack
 * Router. Every view is named by its route's template - under the app's
 * basename, without it - and so are the navigation breadcrumbs; an error a
 * route throws arrives once, unhandled, on the view of the route it broke.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, type Run } from "../harness/fixture";
import { UUIDV7 } from "../harness/validate";

/** Clicks each link in turn, waiting for what it renders; the view id after each. */
async function visit(t: Run, steps: [link: string, shows: string][]): Promise<string[]> {
  const ids = [await t.traceId()];
  for (const [link, shows] of steps) {
    await t.page.click(link);
    await t.page.waitForSelector(shows);
    ids.push(await t.traceId());
  }
  return ids;
}

/** Sends what the page holds and leaves it. */
async function done(t: Run): Promise<void> {
  await t.flush();
  await t.leave();
}

async function viewsOf(t: Run, count: number) {
  const views = await t.collector.waitFor(`${count} views`, () => t.collector.views().length >= count && t.collector.views());
  for (const v of views) expect(v.id).toMatch(UUIDV7);
  return views;
}

forEachBrowser("router adapters", (b) => {
  it("React Router framework mode: route templates from useMatches(), a clientLoader's error from the root ErrorBoundary", async () => {
    const t = await start(b);
    await t.open("/rr-framework/");
    const ids = await visit(t, [
      ["#to-order", "#order"],
      ["#to-file", "#files"],
      ["#to-broken", "#route-error"],
    ]);
    await done(t);
    const views = await viewsOf(t, 4);
    // `:orderId` where a fold says `:id`; the splat's three segments one `:splat*`.
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/rr-framework/"],
      ["push", "/orders/:orderId", "/rr-framework/orders/8812"],
      ["push", "/files/:splat*", "/rr-framework/files/2026/q3/report.pdf"],
      ["push", "/broken/:kind", "/rr-framework/broken/loader"],
    ]);
    expect(views.map((v) => v.id)).toEqual(ids);

    const errors = t.collector.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ cls: "TypeError", msg: "inventory service down", h: false, vid: ids[3], rt: "/broken/:kind" });
    expect(errors[0].fr![0].fn).toMatch(/clientLoader/);
    expect(errors[0].bc!.filter((c) => c.k === "nav").map((c) => c.m)).toEqual([
      "/ → /orders/:orderId",
      "/orders/:orderId → /files/:splat*",
      "/files/:splat* → /broken/:kind",
    ]);
    expect(views[3].ec).toBe(1);
  });

  it("React Router declarative routes: templates from the matched <Route> paths, descendant routes under their parent's", async () => {
    const t = await start(b);
    await t.open("/rr-declarative");
    const ids = await visit(t, [
      ["#to-order", "#order"],
      ["#to-profile", "#profile"],
      ["#to-crash", "#fallback"],
    ]);
    const [own] = await t.eval<{ message: string }[]>("e2e.seen");
    await done(t);
    const views = await viewsOf(t, 4);
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/rr-declarative"],
      ["push", "/orders/:orderId", "/rr-declarative/orders/8812"],
      ["push", "/settings/profile/:tab", "/rr-declarative/settings/profile/email"],
      ["push", "/crash/:kind", "/rr-declarative/crash/render"],
    ]);
    expect(views.map((v) => v.id)).toEqual(ids);

    // Thrown as the route rendered: the view was named before the boundary heard of it.
    const errors = t.collector.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ cls: "TypeError", msg: own.message, h: false, vid: ids[3], rt: "/crash/:kind", tg: { area: "pricing" } });
    expect(errors[0].fr![0].fn).toMatch(/PriceTag/);
    expect(errors[0].bc!.filter((c) => c.k === "nav").map((c) => c.m)).toEqual([
      "/ → /orders/:orderId",
      "/orders/:orderId → /settings/profile/:tab",
      "/settings/profile/:tab → /crash/:kind",
    ]);
  });

  it("TanStack Router: templates from the deepest match's fullPath, a loader's error from defaultOnCatch and the error component, once", async () => {
    const t = await start(b);
    await t.open("/tanstack");
    const ids = await visit(t, [
      ["#to-order", "#order"],
      ["#to-file", "#files"],
      ["#to-missing", "#not-found"],
      ["#to-broken", "#route-error"],
    ]);
    const seen = await t.eval<string[]>("e2e.seen.map((s) => s.kind)");
    await done(t);
    const views = await viewsOf(t, 5);
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/tanstack"],
      ["push", "/orders/:orderId", "/tanstack/orders/8812"],
      ["push", "/files/:_splat*", "/tanstack/files/2026/q3/report.pdf"],
      ["push", "/missing/:id", "/tanstack/missing/7"],
      ["push", "/broken/:kind", "/tanstack/broken/loader"],
    ]);
    expect(views.map((v) => v.id)).toEqual(ids);

    // The loader's error reached both the router's defaultOnCatch and the
    // error component (and React's root handlers): it is sent once. The
    // notFound() before it is no error.
    expect(seen).toContain("errorComponent");
    const errors = t.collector.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ cls: "TypeError", msg: "inventory service down", h: false, vid: ids[4], rt: "/broken/:kind" });
    expect(errors[0].bc!.filter((c) => c.k === "nav").map((c) => c.m)).toEqual([
      "/ → /orders/:orderId",
      "/orders/:orderId → /files/:_splat*",
      "/files/:_splat* → /missing/:id",
      "/missing/:id → /broken/:kind",
    ]);
  });
});
