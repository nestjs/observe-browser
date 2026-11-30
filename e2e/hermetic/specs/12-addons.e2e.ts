/**
 * 12. The opt-in add-ons (`@nestjs/observe-browser/addons`),
 * in a real page through `init({ integrations })`: failedRequests makes
 * a handled HTTPError of a failed request, clickSpans a span of a click
 * that started requests or took 50 ms or more, longFrames a span of a long
 * animation frame (Chromium only), errorData an error's own fields. Without
 * them, none of it.
 */
import { expect, it } from "vitest";
import { CANARY, forEachBrowser, scriptOf, start, type Run } from "../harness/fixture";
import { entry } from "../harness/page";
import { MASKED } from "../harness/validate";

/** A failing request, a slow click and a fast one. */
async function act(t: Run) {
  await t.tap("fail");
  await t.marked("failed");
  await t.tap("slow");
  await t.tap("warn");
}

forEachBrowser("add-ons", (b) => {
  it("failedRequests makes a handled HTTPError of a 503, and clickSpans spans of the clicks that sent it or took long", async () => {
    const t = await start(b, { addons: { failedRequests: {}, clickSpans: {} } });
    await t.open("/");
    const viewId = await t.traceId();
    await act(t);
    await t.flush();
    const [error] = await t.collector.waitFor("the failed request's error", () => t.collector.errors().length && t.collector.errors());
    expect(error).toMatchObject({
      cls: "HTTPError",
      msg: "GET /api/orders/:id → 503",
      h: true,
      vid: viewId,
      tg: { status: "503", method: "GET", host: new URL(t.api).host },
    });
    expect(error).not.toHaveProperty("st");
    expect(error).not.toHaveProperty("fr");
    // Handled: no crash.
    expect(t.collector.crashes()).toEqual([]);

    await t.leave();
    const view = await t.collector.waitFor("the view", () => t.collector.views()[0]);
    const clicks = view.t!.filter((s) => s.k === "click");
    // The fast click that started nothing is no span.
    expect(clicks.map((s) => s.n)).toEqual(["button#fail.btn", "button#slow.btn.primary"]);
    const request = view.t!.find((s) => s.n === "GET /api/orders/:id")!;
    expect(request.ui).toBe("button#fail.btn");
    // From the click to the end of the request it started.
    expect(clicks[0].so).toBeLessThanOrEqual(request.so);
    expect(clicks[0].so + clicks[0].d).toBeGreaterThanOrEqual(request.so + request.d - 1);
    expect(request.d).toBeGreaterThanOrEqual(30);
    // 150 ms of handling.
    expect(clicks[1].d).toBeGreaterThanOrEqual(150);
  });

  it("longFrames makes a span of a long animation frame, named by its longest script, where the engine has the API", async () => {
    const t = await start(b, { addons: { longFrames: { minDurationMs: 100 } } });
    await t.open("/");
    await t.tap("slow");
    if (b.caps.loaf) await entry(t.page, "long-animation-frame", "e.duration >= 150 && e.scripts.length > 0");
    // The SDK's own observer hears of it a task later.
    await t.eval(`new Promise((r) => setTimeout(r, 100))`);
    await t.leave();
    const view = await t.collector.waitFor("the view", () => t.collector.views()[0]);
    const frames = (view.t || []).filter((s) => s.k === "lf");
    if (!b.caps.loaf) return expect(frames).toEqual([]);
    // The click's frame, by its longest script: a path on this origin, no
    // query (its token stays behind), and the handler where the engine names
    // it. A frame no script made (the load's, often) is "long frame".
    const slow = frames.find((s) => s.n.startsWith(`${scriptOf("plain")}`));
    expect(slow, `the click's frame among ${JSON.stringify(frames)}`).toBeDefined();
    expect(slow!.n).toMatch(new RegExp(`^${scriptOf("plain").replace(/[.]/g, "\\.")}( blockMainThread)?$`));
    expect(slow!.d).toBeGreaterThanOrEqual(150);
    for (const f of frames) expect(f.n === "long frame" || f.n.startsWith("/")).toBe(true);
    expect(frames.length).toBeLessThanOrEqual(10);
  });

  it("errorData sends an error's own primitive fields, masked, and none of its objects", async () => {
    const t = await start(b, { addons: { errorData: {} } });
    await t.open("/");
    await t.tap("data");
    await t.flush();
    const [error] = await t.collector.waitFor("the error", () => t.collector.errors().length && t.collector.errors());
    expect(error).toMatchObject({ cls: "RangeError", msg: "order total out of range", h: true });
    expect(error.ex).toEqual({ code: "E_TOTAL", status: 409, retryable: true, url: `${t.api}/api/orders?token=${MASKED}` });
    expect(JSON.stringify(error)).not.toContain(CANARY);
  });

  it("sends none of it without the add-ons", async () => {
    const t = await start(b);
    await t.open("/");
    await act(t);
    await t.tap("data");
    await t.flush();
    const [error] = await t.collector.waitFor("the captured error", () => t.collector.errors().length && t.collector.errors());
    await t.leave();
    const view = await t.collector.waitFor("the view", () => t.collector.views()[0]);
    expect(t.collector.errors()).toHaveLength(1);
    expect(error).not.toHaveProperty("ex");
    expect(view.t!.filter((s) => s.k)).toEqual([]);
  });
});
