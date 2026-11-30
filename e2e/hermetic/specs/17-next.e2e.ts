/**
 * 17. Next.js, in an app wired as this package's docs say and built and
 * served as an app is: `next build` (Turbopack), debug ids from the CLI,
 * `next start` under a base path. The SDK starts in
 * `instrumentation-client.ts`; `ObserveRoutes` names each view by its
 * route's template, in the App Router and in the Pages Router, without the
 * base path; an error a page throws - in the browser or on the server -
 * arrives once, unhandled, from `error.tsx`, on the view of the route it broke.
 */
import { expect, it } from "vitest";
import { debugIdsOf, forEachBrowser, start, until, type Run } from "../harness/fixture";
import { UUIDV7 } from "../harness/validate";

/** The view after `from`, once the SDK has started it. */
const nextView = (t: Run, from: string) =>
  until("the next view", async () => {
    const id = await t.traceId();
    return id !== from && id;
  });

/** Clicks a link, waits for what it renders, and returns the id of the view it started. */
async function go(t: Run, link: string, shows: string): Promise<string> {
  const from = await t.traceId();
  await t.page.click(link);
  await t.page.waitForSelector(shows);
  return nextView(t, from);
}

/**
 * Back in history, waiting as `go` does. Only ever to the entry the
 * document loaded at: Playwright's WebKit crashes on leaving a page after a
 * traversal to an entry `pushState` made - going forward always is one - on
 * the plain page too, and with the SDK off.
 */
async function back(t: Run, shows: string): Promise<string> {
  const from = await t.traceId();
  await t.eval("history.back()");
  await t.page.waitForSelector(shows);
  return nextView(t, from);
}

/** Sends what the page holds, leaves it, and returns the views the collector has, `count` at least. */
async function viewsOf(t: Run, count: number) {
  await t.flush();
  await t.leave();
  const views = await t.collector.waitFor(`${count} views`, () => t.collector.views().length >= count && t.collector.views());
  for (const v of views) expect(v.id).toMatch(UUIDV7);
  return views;
}

/** Per view, the requests its page made to the backend - whatever Next itself fetched on the way (prefetches, page data). */
const toBackend = (t: Run, views: Awaited<ReturnType<typeof viewsOf>>) => {
  const host = new URL(t.api).host;
  return views.map((v) => (v.t || []).filter((s) => s.h === host));
};

const ORDER = '#order[data-status^="loaded"]';

forEachBrowser("Next.js", (b) => {
  it("App Router: names each view by its route template - a dynamic route loaded directly too - across links and back, and reports a page's render error from error.tsx", async () => {
    const t = await start(b);
    await t.open("/next/orders/8812");
    await t.page.waitForSelector(ORDER);
    const ids = [await t.traceId()];
    ids.push(await go(t, "#to-file", "#files"));
    ids.push(await back(t, ORDER));
    ids.push(await go(t, "#to-crash", "#route-error"));
    const views = await viewsOf(t, 4);
    // `:orderId` where a fold says `:id`; the catch-all's three segments one `:slug*`.
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/orders/:orderId", "/next/orders/8812"],
      ["push", "/files/:slug*", "/next/files/2026/q3/report.pdf"],
      ["back", "/orders/:orderId", "/next/orders/8812"],
      ["push", "/crash/:kind", "/next/crash/render"],
    ]);
    expect(views.map((v) => v.id)).toEqual(ids);

    // Each order view has the fetch its page made as it mounted, under its own trace.
    const own = toBackend(t, views);
    expect(own.map((spans) => spans.map((s) => s.n))).toEqual([["GET /api/orders/:id"], [], ["GET /api/orders/:id"], []]);
    const parents = [0, 2].map((i) => `00-${views[i].id.replace(/-/g, "")}-${own[i][0].s}-01`);
    expect(t.backend.api().map((hit) => hit.traceparent)).toEqual(parents);

    // Thrown as the page rendered, caught by error.tsx: once, on that page's view.
    const errors = t.collector.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ cls: "TypeError", msg: "price unavailable", h: false, vid: ids[3], rt: "/crash/:kind" });
    expect(errors[0].bc!.filter((c) => c.k === "nav").map((c) => c.m)).toEqual([
      "/orders/:orderId → /files/:slug*",
      "/files/:slug* → /orders/:orderId",
      "/orders/:orderId → /crash/:kind",
    ]);
    expect(views[3].ec).toBe(1);
    // The frame of the page that threw names its chunk's debug id, as the CLI wrote it after the build.
    expect(debugIdsOf("next")).toContain(errors[0].fr![0].di);
  });

  it("App Router: a link from the home page starts a view with its own request, and a server error arrives with its digest", async () => {
    const t = await start(b);
    await t.open("/next");
    const ids = [await t.traceId()];
    ids.push(await go(t, "#to-order", ORDER));
    ids.push(await go(t, "#to-broken", "#route-error"));
    const views = await viewsOf(t, 3);
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/", "/next"],
      ["push", "/orders/:orderId", "/next/orders/8812"],
      ["push", "/broken/:kind", "/next/broken/server"],
    ]);
    expect(views.map((v) => v.id)).toEqual(ids);
    expect(toBackend(t, views).map((spans) => spans.map((s) => s.n))).toEqual([[], ["GET /api/orders/:id"], []]);

    // In production the browser gets no message of a server error, only the digest that names it in the server's log.
    const errors = t.collector.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ h: false, vid: ids[2], rt: "/broken/:kind", tg: { digest: expect.stringMatching(/\S/) } });
    expect(errors[0].msg).not.toContain("inventory service down");
    expect(views[2].ec).toBe(1);
  });

  it("Pages Router: names each view by its page's template - a dynamic page loaded directly too - across links and back", async () => {
    const t = await start(b);
    await t.open("/next/legacy/items/42");
    await t.page.waitForSelector("#item");
    const ids = [await t.traceId()];
    ids.push(await go(t, "#to-doc", "#doc"));
    ids.push(await back(t, "#item"));
    ids.push(await go(t, "#to-legacy", "#legacy"));
    const views = await viewsOf(t, 4);
    expect(views.map((v) => [v.nav, v.rt, v.url])).toEqual([
      ["load", "/legacy/items/:itemId", "/next/legacy/items/42"],
      ["push", "/legacy/docs/:path*", "/next/legacy/docs/guides/setup"],
      ["back", "/legacy/items/:itemId", "/next/legacy/items/42"],
      ["push", "/legacy", "/next/legacy"],
    ]);
    expect(views.map((v) => v.id)).toEqual(ids);
    expect(t.collector.errors()).toEqual([]);
  });
});
