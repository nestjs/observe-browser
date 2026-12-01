/**
 * 3. Fetch and XHR: a span per request (`t`), and trace context only where
 * it is wanted - `traceparent` and `tracestate: observe=b1` on requests to a
 * propagation target, nothing at all on any other, so a third party's CORS
 * never sees a header it did not allow. A `traceparent` already on a request
 * (OpenTelemetry web's) is kept, and its span recorded under that trace (`tr`).
 */
import { expect, it } from "vitest";
import { CANARY, forEachBrowser, start, type Run } from "../harness/fixture";
import type { Span } from "../harness/collector";

/** Closes the view the requests ran in and sends it. */
async function sendView(t: Run) {
  await t.eval(`e2e.navigate("/done")`);
  await t.flush();
  return t.collector.waitFor("the load view", () => t.collector.views().find((v) => v.nav === "load"));
}

const hex = (id: string) => id.replace(/-/g, "");

forEachBrowser("fetch and XHR", (b) => {
  it("propagates to its targets by fetch and XHR, and never to a third party", async () => {
    const t = await start(b); // targets: the page's origin and the backend
    await t.open("/");
    const viewId = await t.traceId();
    const results = await t.requests([
      { via: "fetch", url: "/api/same/1" },
      { via: "fetch", url: `${t.api}/api/orders/1002?token=${CANARY}` },
      { via: "xhr", url: `${t.api}/api/orders/1003?token=${CANARY}` },
      { via: "fetch", url: `${t.third}/api/pixel/1` },
      { via: "xhr", url: `${t.third}/api/pixel/2` },
      { via: "fetch", method: "POST", url: `${t.api}/api/fail?status=503` },
      { via: "fetch", url: "http://127.0.0.1:9/api/refused" },
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 503, 0]);
    const view = await sendView(t);
    const spans = view.t!.filter((s) => s.n !== "GET /api/boot");
    const byName = (n: string, h: string) => spans.filter((s) => s.n === n && s.h === h);
    const host = (origin: string) => new URL(origin).host;

    // Targets: one span each, its id the traceparent's parent id, flags sampled.
    const expectPropagated = (span: Span | undefined, hit: { traceparent?: string; tracestate?: string } | undefined) => {
      expect(span).toBeDefined();
      expect(span!.p).toBe(1);
      expect(span).not.toHaveProperty("tr");
      expect(hit?.traceparent).toBe(`00-${hex(viewId)}-${span!.s}-01`);
      expect(hit?.tracestate).toBe("observe=b1");
    };
    expectPropagated(byName("GET /api/same/:id", host(t.origin))[0], t.pageServer.api().find((h) => h.path === "/api/same/1"));
    const orders = byName("GET /api/orders/:id", host(t.api));
    expect(orders).toHaveLength(2);
    for (const path of ["/api/orders/1002", "/api/orders/1003"]) {
      const hit = t.backend.api().find((h) => h.path === path)!;
      expectPropagated(orders.find((s) => hit.traceparent?.endsWith(`-${s.s}-01`)), hit);
    }
    // The backend's CORS was asked for both headers, as a cross-origin API must allow them.
    for (const pre of t.backend.preflights()) expect(pre.preflight).toEqual(expect.arrayContaining(["traceparent", "tracestate"]));
    expect(t.backend.preflights().length).toBeGreaterThanOrEqual(1);

    // The third party: both requests arrived, bare - no trace headers, so no preflight either.
    expect(t.thirdParty.preflights()).toEqual([]);
    expect(t.thirdParty.api().map((h) => [h.path, h.traceparent, h.tracestate])).toEqual(
      expect.arrayContaining([
        ["/api/pixel/1", undefined, undefined],
        ["/api/pixel/2", undefined, undefined],
      ]),
    );
    const pixels = byName("GET /api/pixel/:id", host(t.third));
    expect(pixels.map((s) => [s.p, s.sc, s.m])).toEqual([
      [0, 200, "GET"],
      [0, 200, "GET"],
    ]);

    // Failures are spans too: the status, or 0 when there was none.
    expect(byName("POST /api/fail", host(t.api)).map((s) => [s.sc, s.p, s.m])).toEqual([[503, 1, "POST"]]);
    expect(byName("GET /api/refused", "127.0.0.1:9").map((s) => [s.sc, s.p])).toEqual([[0, 0]]);
    expect(spans).toHaveLength(7);
    // Wait on the network: the union of the spans, never less than the longest.
    expect(view.fm).toBeGreaterThanOrEqual(Math.max(...spans.map((s) => s.d)));
  });

  it("keeps a traceparent the page set, and records the span under its trace", async () => {
    const t = await start(b);
    await t.open("/");
    const viewId = await t.traceId();
    const otel = { trace: "4bf92f3577b34da6a3ce929d0e0e4736", span: "00f067aa0ba902b7" };
    // A UUIDv7 trace of its own (OpenTelemetry web minting v7 ids): the agent would adopt it.
    const v7 = { trace: "0192f3a17c4e7b219a3d5f0e2c8b1a44", span: "1111222233334444" };
    await t.requests([
      { via: "fetch", url: `${t.api}/api/orders/2001`, headers: { traceparent: `00-${otel.trace}-${otel.span}-01`, tracestate: "vendor=1" } },
      { via: "xhr", url: `${t.api}/api/orders/2002`, headers: { traceparent: `00-${otel.trace}-${otel.span}-01` } },
      { via: "fetch", url: `${t.api}/api/orders/2003`, headers: { traceparent: `00-${v7.trace}-${v7.span}-01` } },
    ]);
    const view = await sendView(t);
    const hit = (n: number) => t.backend.api().find((h) => h.path === `/api/orders/${n}`)!;
    // Kept exactly; `observe=b1` only beside a UUIDv7 id.
    expect([hit(2001).traceparent, hit(2001).tracestate]).toEqual([`00-${otel.trace}-${otel.span}-01`, "vendor=1"]);
    expect([hit(2002).traceparent, hit(2002).tracestate]).toEqual([`00-${otel.trace}-${otel.span}-01`, undefined]);
    expect([hit(2003).traceparent, hit(2003).tracestate]).toEqual([`00-${v7.trace}-${v7.span}-01`, "observe=b1"]);
    const spans = view.t!.filter((s) => s.n === "GET /api/orders/:id");
    expect(spans.map((s) => [s.tr, s.s, s.p]).sort()).toEqual(
      [
        [otel.trace, otel.span, 1],
        [otel.trace, otel.span, 1],
        [v7.trace, v7.span, 1],
      ].sort(),
    );
    expect(spans.every((s) => s.tr !== hex(viewId))).toBe(true);
  });

  it("propagates to its own origin only, by default", async () => {
    const t = await start(b, { defaultTargets: true });
    await t.open("/");
    const viewId = await t.traceId();
    await t.requests([
      { via: "fetch", url: "/api/same/1" },
      { via: "fetch", url: `${t.api}/api/orders/3001` },
      { via: "xhr", url: `${t.api}/api/orders/3002` },
    ]);
    const view = await sendView(t);
    const same = t.pageServer.api().find((h) => h.path === "/api/same/1")!;
    const span = view.t!.find((s) => s.n === "GET /api/same/:id")!;
    expect(same.traceparent).toBe(`00-${hex(viewId)}-${span.s}-01`);
    expect(t.backend.preflights()).toEqual([]);
    expect(t.backend.api().map((h) => [h.path, h.traceparent, h.tracestate]).sort()).toEqual([
      ["/api/orders/3001", undefined, undefined],
      ["/api/orders/3002", undefined, undefined],
    ]);
    expect(view.t!.filter((s) => s.h === new URL(t.api).host).map((s) => s.p)).toEqual([0, 0]);
  });

  it("names the real click that started a request, and none for what the page loaded itself", async () => {
    const t = await start(b);
    await t.open("/");
    await t.tap("fetch");
    // The request has to be back before the view is left: its span is written as it ends.
    await t.marked("fetched");
    const view = await sendView(t);
    const clicked = view.t!.find((s) => s.n.startsWith("GET /api/orders/"))!;
    expect(clicked.ui).toMatch(/^button#fetch\b/);
    expect(view.t!.find((s) => s.n === "GET /api/boot")!.ui).toBeUndefined();
  });

  it("records each request of a reused XHR once, and one opened again in flight as aborted", async () => {
    const t = await start(b);
    await t.open("/");
    await t.eval(`(async () => {
      const send = (x, url) => new Promise((resolve) => {
        x.onloadend = resolve;
        x.open("GET", url);
        x.send();
      });
      // One instance, sent again once it is done.
      const x = new XMLHttpRequest();
      await send(x, ${JSON.stringify(`${t.api}/api/orders/4001`)});
      await send(x, ${JSON.stringify(`${t.api}/api/orders/4002`)});
      // One opened again while its request is still out: that request is cancelled.
      const y = new XMLHttpRequest();
      y.open("GET", ${JSON.stringify(`${t.api}/slow/held.js?ms=1500`)});
      y.send();
      await new Promise((r) => setTimeout(r, 200));
      await send(y, ${JSON.stringify(`${t.api}/api/orders/4003`)});
    })()`);
    const view = await sendView(t);
    const spans = view.t!.filter((s) => s.h === new URL(t.api).host);
    expect(spans.map((s) => [s.n, s.sc === 0 ? "aborted" : "done"])).toEqual([
      ["GET /api/orders/:id", "done"],
      ["GET /api/orders/:id", "done"],
      ["GET /slow/held.js", "aborted"],
      ["GET /api/orders/:id", "done"],
    ]);
  });
});
