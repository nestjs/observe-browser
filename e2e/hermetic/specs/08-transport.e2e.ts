/**
 * 8. Transport: leaving the page delivers the view still open, by
 * `sendBeacon` on pagehide; the 5 s timer and `flush()` use `fetch` with
 * `keepalive` and no credentials. However much is queued, every beacon is
 * at most 64 KiB of UTF-8 and 20 views or errors - split, never lost.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start } from "../harness/fixture";
import { MAX_BEACON_BYTES } from "../harness/collector";

forEachBrowser("transport", (b) => {
  it("delivers the open view by sendBeacon when the page is left", async () => {
    const t = await start(b);
    await t.open("/");
    const viewId = await t.traceId();
    await t.tap("slow");
    await t.leave();
    const beacon = await t.collector.waitFor("the pagehide beacon", () => t.collector.received.find((r) => r.beacon?.views.some((v) => v.id === viewId)));
    // sendBeacon's text body is a no-cors request; the SDK's fetch is a cors one.
    expect(beacon.mode).toBe("no-cors");
    expect(beacon.origin).toBe(t.origin);
    expect(beacon.contentType).toMatch(/^text\/plain;\s*charset=utf-8$/i);
    const calls = await t.transport();
    expect(calls.map((c) => [c.via, c.ok, c.page])).toEqual([["beacon", true, "/"]]);
    expect(calls[0].bytes).toBe(beacon.bytes);
    expect(t.collector.received).toHaveLength(1);
  });

  it("flushes by fetch, keepalive and without credentials, as a cors request", async () => {
    const t = await start(b);
    await t.open("/");
    await t.tap("capture");
    await t.flush();
    const [r] = await t.collector.waitFor("the flushed beacon", () => t.collector.received.length && t.collector.received);
    expect(r.mode).toBe("cors");
    expect(await t.transport()).toEqual([expect.objectContaining({ via: "fetch", keepalive: true, credentials: "omit", status: 202 })]);
  });

  it("splits many large errors into beacons of at most 64 KiB and 20 errors, losing none", async () => {
    const t = await start(b);
    await t.open("/");
    // 40 errors, each near the caps in multi-byte UTF-8: a 1,000-character
    // message of 3-byte characters, a 16 KiB stack of 2-byte ones.
    await t.eval(`(() => {
      for (let i = 0; i < 40; i++) {
        const e = new Error("big " + i + " " + "€".repeat(1000));
        e.stack = "Error: big " + i + "\\n" + Array.from({ length: 400 }, (_, j) => "    at fn" + j + " (" + location.origin + "/assets/żółć-" + j + ".js:" + (j + 1) + ":7)").join("\\n");
        e2e.observe.captureError(e);
      }
    })()`);
    // And 25 views, closed by navigating.
    await t.eval(`(() => { for (let i = 0; i < 25; i++) e2e.navigate("/p/" + i); })()`);
    await t.flush();
    const errors = await t.collector.waitFor("40 errors", () => t.collector.errors().length >= 40 && t.collector.errors());
    const views = await t.collector.waitFor("25 views", () => t.collector.views().length >= 25 && t.collector.views());
    expect(errors.map((e) => e.msg.split(" ").slice(0, 2).join(" "))).toEqual(Array.from({ length: 40 }, (_, i) => `big ${i}`));
    expect(views.map((v) => v.url)).toEqual(["/", ...Array.from({ length: 24 }, (_, i) => `/p/${i}`)]);
    const posts = t.collector.received;
    expect(posts.length).toBeGreaterThanOrEqual(10);
    for (const r of posts) {
      expect(r.status).toBe(202);
      expect(r.bytes).toBeLessThanOrEqual(MAX_BEACON_BYTES);
      expect(r.beacon!.views.length).toBeLessThanOrEqual(20);
      expect(r.beacon!.errors.length).toBeLessThanOrEqual(20);
    }
    // Packed close to the limit, not one error per beacon.
    expect(Math.max(...posts.map((r) => r.bytes))).toBeGreaterThan(MAX_BEACON_BYTES * 0.7);
    // Each error as captured, cut only to the caps.
    for (const e of errors) {
      expect(e.msg.length).toBeLessThanOrEqual(1024);
      expect(e.st!.length).toBeLessThanOrEqual(16 * 1024);
      expect(e.fr).toHaveLength(30);
    }
    // All by fetch, each once and accepted; keepalive only the burst's first:
    // the 64 KiB keepalive budget is the page's, and Firefox frees a
    // request's share late, turning down the next keepalive of a burst.
    const calls = await t.transport();
    expect(calls.map((c) => [c.via, c.status])).toEqual(posts.map(() => ["fetch", 202]));
    expect(calls.map((c) => c.keepalive)).toEqual(posts.map((_, i) => i === 0));
  });
});
