/**
 * 6. Sampling: the session's draw `r` decides it once (sampled while
 * `r < sr`), so a session seeded in sessionStorage makes it deterministic.
 * A sampled-out session sends nothing at all - yet still propagates, its
 * traceparent flagged unsampled. The server may lower the rate (the session
 * is re-decided with the same draw, and remembers the rate), never raise it.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, until, type Run } from "../harness/fixture";

async function act(t: Run) {
  await t.requests([{ via: "fetch", url: "/api/orders/1" }]);
  await t.tap("capture");
  await t.tap("throw");
  await until("the uncaught error", () => t.eval<boolean>(`e2e.seen.some((s) => s.kind === "error")`));
  await t.tap("navigate");
}

forEachBrowser("sampling", (b) => {
  it("sends nothing from a sampled-out session, and propagates it unsampled", async () => {
    const t = await start(b, { options: { sampleRate: 0.5 }, session: { r: 0.75, sr: 0.5 } });
    await t.open("/");
    const viewId = await t.traceId();
    await act(t);
    await t.flush();
    await t.leave();
    expect(await t.transport()).toEqual([]);
    expect(t.collector.received).toEqual([]);
    const hit = t.pageServer.api().find((h) => h.path === "/api/orders/1")!;
    expect(hit.traceparent).toMatch(new RegExp(`^00-${viewId.replace(/-/g, "")}-[0-9a-f]{16}-00$`));
    expect(hit.tracestate).toBe("observe=b1");
  });

  it("sends a sampled-in session's beacons at its rate", async () => {
    const t = await start(b, { options: { sampleRate: 0.5 }, session: { r: 0.25, sr: 0.5 } });
    await t.open("/");
    await act(t);
    await t.flush();
    await t.collector.waitFor("the errors", () => t.collector.errors().length >= 2);
    expect(t.collector.accepted().map((beacon) => [beacon.sr, beacon.sid])).toEqual([[0.5, "s_e2eSeeded000001"]]);
    expect(t.pageServer.api().find((h) => h.path === "/api/orders/1")!.traceparent).toMatch(/-01$/);
  });

  it("goes quiet when the server lowers the rate under the session's draw", async () => {
    const t = await start(b, { session: { r: 0.5, sr: 1 } });
    t.collector.defaults.sampleRate = 0.25;
    await t.open("/");
    await t.tap("capture");
    await t.flush();
    const [first] = await t.collector.waitFor("the first beacon", () => (t.collector.received.length ? t.collector.received : undefined));
    expect(first.reply).toMatchObject({ sampleRate: 0.25 });
    expect((await t.session())!.sr).toBe(0.25);
    // Sampled out from here on - and on the next page of the session. (A
    // navigation, not a reload: Playwright's WebKit crashes leaving a page
    // reloaded after a pushState, with or without the SDK.)
    await act(t);
    await t.flush();
    await t.open("/next-page");
    await act(t);
    await t.flush();
    await t.leave();
    expect(await t.transport()).toHaveLength(1);
    expect(t.collector.received).toHaveLength(1);
  });

  it("keeps sending at a lowered rate above the draw, and never takes a higher one", async () => {
    const t = await start(b, { session: { r: 0.1, sr: 1 } });
    t.collector.replyOnce({ sampleRate: 0.25 });
    await t.open("/");
    await t.tap("capture");
    await t.flush();
    await t.collector.waitFor("the first beacon", () => t.collector.received.length === 1);
    // A higher rate is ignored, whatever the reply says.
    t.collector.replyOnce({ sampleRate: 0.9, force: true });
    await t.tap("capture");
    await t.flush();
    await t.collector.waitFor("the second beacon", () => t.collector.received.length === 2);
    expect(t.collector.received[1].reply).toMatchObject({ sampleRate: 0.9 });
    await t.reload();
    await t.tap("capture");
    await t.flush();
    await t.leave();
    await t.collector.waitFor("both pages' load views", () => t.collector.views().length >= 2);
    // Two errors, the first page's view (on its pagehide), the reloaded page's error and view.
    expect(t.collector.accepted().map((beacon) => beacon.sr)).toEqual([1, 0.25, 0.25, 0.25, 0.25]);
    expect(await t.transport()).toHaveLength(5);
  });
});
