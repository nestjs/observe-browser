/**
 * 7. Pause, and the other refusals. After a reply with `pauseSeconds` (a 429
 * rate cap, or a 202 at the budget wall) nothing is sent until the pause has
 * passed - across a reload too, since the session keeps it - and then what
 * was held goes. A refused beacon's own contents are not sent again.
 *
 * The API's 401 (an unknown or revoked key) and 403 (an origin the key does
 * not allow) carry `Access-Control-Allow-Origin: *`: the page reads them, and
 * the SDK stops for the page - sending, recording, propagating trace context:
 * one refused request per page load. A
 * refusal it cannot read (a proxy or load balancer without CORS) is a
 * network failure to it, and it backs off. A 413 drops that beacon, not the
 * next.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, until, type Run } from "../harness/fixture";

const capture = (t: Run, msg: string) => t.eval(`e2e.observe.captureError(new Error(${JSON.stringify(msg)}))`);
const fetches = async (t: Run) => (await t.transport()).filter((c) => c.via === "fetch");

forEachBrowser("pause and refusals", (b) => {
  it("sends nothing during a 429's pauseSeconds, then what it held", async () => {
    const t = await start(b);
    t.collector.replyOnce({ status: 429, pauseSeconds: 3 });
    await t.open("/");
    await capture(t, "refused");
    await t.flush();
    const [refused] = await t.collector.waitFor("the refused beacon", () => (t.collector.received.length ? t.collector.received : undefined));
    expect(refused.status).toBe(429);
    const { pu } = (await t.session())!;
    expect(pu).toBeGreaterThanOrEqual(refused.at + 3000 - 50);
    expect(pu).toBeLessThanOrEqual(Date.now() + 3000);

    // Held while paused: an error, and the load view a navigation closes.
    await capture(t, "held");
    await t.eval(`e2e.navigate("/held")`);
    await t.flush();
    await t.eval(`dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }))`);
    expect(await t.transport()).toHaveLength(1);
    // Until the pause ends, flushing as fast as a page could: then the first beacon goes.
    const next = await until(
      "a beacon after the pause",
      async () => {
        await t.flush();
        return t.collector.received[1];
      },
      10_000,
    );
    expect(next.at).toBeGreaterThanOrEqual(pu!);
    expect(next.status).toBe(202);
    expect(t.collector.errors().map((e) => e.msg)).toEqual(["held"]);
    expect(t.collector.views().map((v) => v.nav)).toEqual(["load"]);
  });

  it("keeps a pause across a reload, and takes one from an accepted beacon too", async () => {
    const t = await start(b);
    // A 202 at the budget wall: stored, and then a pause.
    t.collector.replyOnce({ pauseSeconds: 2 });
    await t.open("/");
    await capture(t, "accepted");
    await t.flush();
    await t.collector.waitFor("the accepted beacon", () => t.collector.errors().length === 1);
    const { pu } = (await t.session())!;
    // The reload's pagehide, and the new page's flushes, all wait.
    await t.reload();
    await capture(t, "after the reload");
    await t.flush();
    expect(await t.transport()).toHaveLength(1);
    const next = await until(
      "a beacon after the pause",
      async () => {
        await t.flush();
        return t.collector.received[1];
      },
      10_000,
    );
    expect(next.at).toBeGreaterThanOrEqual(pu!);
    expect(t.collector.errors().map((e) => e.msg)).toEqual(["accepted", "after the reload"]);
  });

  it("backs off after a refusal it cannot read, as from a proxy without CORS", async () => {
    const t = await start(b);
    // Every beacon refused, by something in front of the API that answers
    // without the API's CORS header.
    t.collector.defaults.status = 403;
    t.collector.defaults.unreadable = true;
    await t.open("/");
    await capture(t, "refused");
    await t.flush();
    // Unreadable, so to the page a network failure - one that may have arrived.
    const [call] = await until("the failed fetch", async () => {
      const list = await fetches(t);
      return list[0]?.error ? list : undefined;
    });
    expect(call.status).toBeUndefined();
    expect(call.error).toMatch(/TypeError|NetworkError|Load failed|Failed to fetch|access control/);
    expect(t.collector.received.map((r) => r.status)).toEqual([403]);
    // The next try is 10 s away: nothing by fetch now.
    await capture(t, "held");
    await t.flush();
    expect(await t.transport()).toHaveLength(1);
    // But leaving the page is its last chance, and sendBeacon costs nothing
    // to try: the hide-time flush does not wait out a failure.
    await t.leave();
    await until("the beacon", () => t.collector.received.length == 2);
    expect((await t.transport()).map((c) => c.via)).toEqual(["fetch", "beacon"]);
  });

  for (const [status, why] of [
    [403, "an origin the key does not allow"],
    [401, "a key revoked while the page is open"],
  ] as const) {
    it(`stops for the page after the API's ${status}: ${why}`, async () => {
      const t = await start(b);
      // The API refuses every beacon alike: the page's first is its last.
      t.collector.defaults.status = status;
      await t.open("/");
      await capture(t, "refused");
      await t.flush();
      await until("the refused fetch", async () => (await fetches(t))[0]?.status === status);
      await capture(t, "never sent");
      // Off for the page: a request to a propagation target goes out as the page made it.
      await t.eval(`e2e.request({ via: "fetch", url: ${JSON.stringify(`${t.api}/api/after-refusal`)} })`);
      const hit = t.backend.api().find((h) => h.path === "/api/after-refusal");
      expect(hit).toBeDefined();
      expect([hit!.traceparent, hit!.tracestate]).toEqual([undefined, undefined]);
      await t.eval(`e2e.navigate("/next")`);
      await t.flush();
      await t.leave();
      expect(await t.transport()).toHaveLength(1);
      expect(t.collector.received.map((r) => r.status)).toEqual([status]);
    });
  }

  it("drops a beacon refused with 413, and sends the next", async () => {
    const t = await start(b);
    t.collector.replyOnce({ status: 413 });
    await t.open("/");
    await capture(t, "too big, says the server");
    await t.flush();
    await t.collector.waitFor("the refused beacon", () => t.collector.received.length === 1);
    await capture(t, "next");
    await t.flush();
    await t.collector.waitFor("the next beacon", () => t.collector.received.length === 2);
    expect(t.collector.received.map((r) => r.status)).toEqual([413, 202]);
    expect(t.collector.errors().map((e) => e.msg)).toEqual(["next"]);
  });
});
