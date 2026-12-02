/**
 * 4. Errors: `window.onerror`, `unhandledrejection` and `captureError`, each
 * with frames parsed from the engine's own stack format (V8's `at fn (url)`,
 * SpiderMonkey's and JavaScriptCore's `fn@url`), checked against the
 * bundle's text; breadcrumbs in order, offsets ms before the error, the
 * last just before it; URLs masked everywhere; `beforeSend` changing or
 * dropping what is sent. The React fixture's `ObserveErrorBoundary` too.
 */
import { expect, it } from "vitest";
import { bundleOf, CANARY, forEachBrowser, scriptOf, start, until, type Run } from "../harness/fixture";
import type { WireError } from "../harness/collector";
import { MASKED } from "../harness/validate";

type Seen = { kind: string; name?: string; message?: string; stack?: string };
const seenOf = (t: Run) => t.eval<Seen[]>("e2e.seen");
const marksOf = (t: Run) => t.eval<Record<string, number>>("e2e.marks");

/**
 * A frame's function: V8 names a method call by its receiver too - an event
 * listener's frame is `HTMLButtonElement.rejectLater` in Chrome, `rejectLater`
 * in Firefox and WebKit.
 */
const fnOf = (f: { fn: string }) => f.fn.replace(/^[A-Z]\w*\./, "");

/**
 * The frame's line (1-based) is the bundle's line with `snippet`, and its
 * column (1-based) is on it. Engines put the column in different places for
 * the same throw: in `return order.customer.id` V8 at `id`, SpiderMonkey at
 * `return`, JavaScriptCore at the `.` before `id`; in `new RangeError(…)` V8
 * and SpiderMonkey at `new`, JavaScriptCore at the `(`.
 */
function expectAt(code: string, frame: { l: number; c: number }, snippet: string) {
  const line = code.split("\n")[frame.l - 1] ?? "";
  expect(line, `line ${frame.l} of the bundle`).toContain(snippet);
  expect(frame.c).toBeGreaterThanOrEqual(1);
  expect(frame.c).toBeLessThanOrEqual(line.length + 1);
}

/** Each frame was read from the engine's own stack: its `url:line:column` is in it. */
function expectReadFrom(e: WireError) {
  for (const f of e.fr!) expect(e.st).toContain(`${f.u}:${f.l}:${f.c}`);
}

forEachBrowser("errors", (b) => {
  it("reports uncaught, rejected and captured errors with the engine's frames and the trail before each", async () => {
    const t = await start(b);
    await t.open(`/checkout?coupon=SPRING&password=${CANARY}`);
    await t.tap("warn");
    await t.page.click("#email");
    await t.tap("fetch");
    await t.marked("fetched");
    await t.tap("navigate");
    await t.eval(`e2e.observe.addBreadcrumb({ message: "coupon applied", level: "info" })`);
    await t.tap("throw");
    await until("the uncaught error", async () => (await seenOf(t)).some((s) => s.kind === "error"));
    await t.tap("reject");
    await until("the rejection", async () => (await seenOf(t)).some((s) => s.kind === "rejection"));
    await t.tap("capture");
    const viewId = await t.traceId();
    const seen = await seenOf(t);
    const marks = await marksOf(t);
    await t.flush();
    const errors = await t.collector.waitFor("three errors", () => t.collector.errors().length >= 3 && t.collector.errors());
    await t.leave();
    const views = await t.collector.waitFor("both views", () => t.collector.views().length >= 2 && t.collector.views());

    const code = bundleOf("plain");
    const masked = (s?: string) => s?.replaceAll(`token=${CANARY}`, `token=${MASKED}`);
    const [uncaught, rejected, captured] = errors;
    const own = (kind: string) => seen.find((s) => s.kind === kind)!;
    // The script's URL as the engine writes it in a stack - JavaScriptCore
    // leaves the query off - with the query's token masked.
    const bundle = `${t.origin}${scriptOf("plain")}`;
    const url = own("error").stack!.includes(`${bundle}?`) ? `${bundle}?build=1&token=${MASKED}` : bundle;

    // Each as the engine itself worded and traced it, URLs masked.
    expect(uncaught).toMatchObject({ cls: "TypeError", msg: own("error").message, h: false, vid: viewId, rt: "/orders/:id" });
    expect(uncaught.st).toBe(masked(own("error").stack));
    expect(rejected).toMatchObject({ cls: "RangeError", msg: "order total out of range", h: false, vid: viewId, rt: "/orders/:id" });
    expect(rejected.st).toBe(masked(own("rejection").stack));
    expect(captured).toMatchObject({ cls: "TypeError", msg: own("captured").message, h: true, tg: { feature: "checkout", attempt: "2" } });
    expect(captured.st).toBe(masked(own("captured").stack));

    // Frames: the bundle's URL (masked), and the code each line and column point at.
    for (const e of errors) {
      expect(e.fr!.length).toBeGreaterThanOrEqual(1);
      for (const f of e.fr!) expect(f.u).toBe(url);
      expectReadFrom(e);
    }
    expect(uncaught.fr!.slice(0, 2).map(fnOf)).toEqual(["renderOrder", "failLater"]);
    expectAt(code, uncaught.fr![0], "order.customer.id");
    expect(fnOf(rejected.fr![0])).toBe("rejectLater");
    expectAt(code, rejected.fr![0], 'new RangeError("order total out of range")');
    expect(captured.fr!.slice(0, 2).map(fnOf)).toEqual(["renderOrder", "captureIt"]);
    expectAt(code, captured.fr![0], "order.customer.id");
    expectAt(code, captured.fr![1], "renderOrder({})");

    // The trail, oldest first: what the user and the page did before each error.
    const before = [
      ["fetch", "GET /api/boot"],
      ["click", "button#warn.btn[data-test=warn]"],
      ["console", "Order total missing {…} […]"],
      ["click", "input#email[name=email]"],
      ["click", "button#fetch.btn"],
      ["fetch", `GET /api/orders/8812;jsessionid=${MASKED}`],
      ["click", "button#navigate.btn"],
      ["nav", "/checkout → /orders/:id"],
      ["custom", "coupon applied"],
      ["click", "button#throw.btn.danger"],
    ];
    const trail = (e: WireError) => e.bc!.map((c) => [c.k, c.m]);
    expect(trail(uncaught)).toEqual(before);
    expect(trail(rejected)).toEqual([...before, ["click", "button#reject.btn.danger"]]);
    expect(trail(captured)).toEqual([...before, ["click", "button#reject.btn.danger"], ["click", "button#capture.btn"]]);
    expect(uncaught.bc!.find((c) => c.k === "console")!.lv).toBe("warn");
    expect(uncaught.bc!.find((c) => c.k === "custom")!.lv).toBe("info");
    expect(uncaught.bc!.find((c) => c.m.startsWith("GET /api/orders"))!.sc).toBe(200);
    // Offsets: ms before the error, by the page's own clock (each handler marked when it ran).
    const offset = (e: WireError, m: string) => e.bc!.find((c) => c.m === m)!.o;
    const [warn, navigate, thrower] = ["button#warn.btn[data-test=warn]", "button#navigate.btn", "button#throw.btn.danger"];
    // Between two crumbs the offsets are exact: each is stamped inside its click's own dispatch, as its mark is.
    const gap = (earlier: string, later: string, expected: number) =>
      expect(Math.abs(offset(uncaught, earlier) - offset(uncaught, later) - expected)).toBeLessThanOrEqual(40);
    gap(warn, navigate, marks.navigate - marks.warn);
    gap(navigate, thrower, marks.throw - marks.navigate);
    // Back from the error they are counted from when the SDK took it, a moment after the page threw it. A loaded
    // runner stretches that moment (59.9 ms on CI, against the 40 allowed), so it has room of its own: never
    // earlier than the page's own figure, and within a second of it, which a wrong anchor would not be.
    const LATE = 1_000;
    const since = (actual: number, expected: number) => {
      expect(actual).toBeGreaterThanOrEqual(expected - 40);
      expect(actual).toBeLessThanOrEqual(expected + LATE);
    };
    since(offset(uncaught, warn), marks.thrown - marks.warn);
    since(offset(uncaught, navigate), marks.thrown - marks.navigate);
    since(offset(uncaught, thrower), marks.thrown - marks.throw);
    since(offset(captured, "button#capture.btn"), 0);
    // Ending just before the error: the click that set it off.
    expect(uncaught.bc!.at(-1)!.m).toBe(thrower);
    expect(captured.bc!.at(-1)!.o).toBeLessThanOrEqual(LATE);

    // The view the errors happened in counts them; the page's URL kept its query, masked.
    const [load, order] = views;
    expect(load.url).toBe(`/checkout?coupon=SPRING&password=${MASKED}`);
    expect(load.ec).toBeUndefined();
    expect(order.ec).toBe(3);
  });

  it("lets beforeSend change or drop errors and views", async () => {
    const t = await start(b, {
      script: `window.__E2E__.options.beforeSend = (event) => {
        if (event.type === "view") return { type: "view", view: { ...event.view, url: event.view.url.replace(/\\/\\d+/g, "/:n") } };
        if (event.error.message.includes("drop me")) return null;
        if (event.error.message.includes("filter throws")) throw new Error("a bug in the filter");
        return { type: "error", error: { ...event.error, message: "[scrubbed]", stack: undefined, tags: { scrubbed: "yes" }, breadcrumbs: event.error.breadcrumbs.filter((c) => c.type !== "console") } };
      };`,
    });
    await t.open("/orders/8812");
    await t.tap("warn");
    await t.eval(`(() => {
      e2e.observe.captureError(new Error("drop me: jane@example.com"));
      e2e.observe.captureError(new Error("filter throws"));
      e2e.observe.captureError(new Error("keep me: jane@example.com"));
    })()`);
    await t.flush();
    await t.leave();
    const [view] = await t.collector.waitFor("the view", () => (t.collector.views().length ? t.collector.views() : undefined));
    expect(view.url).toBe("/orders/:n");
    // What beforeSend dropped is not counted either.
    expect(view.ec).toBe(1);
    expect(t.collector.errors()).toEqual([
      expect.objectContaining({
        msg: "[scrubbed]",
        tg: { scrubbed: "yes" },
        bc: [expect.objectContaining({ k: "fetch" }), expect.objectContaining({ k: "click", m: "button#warn.btn[data-test=warn]" })],
      }),
    ]);
    expect(JSON.stringify(t.collector.accepted())).not.toContain("jane@example.com");
  });

  it("reports what ObserveErrorBoundary catches once, unhandled, with its tags and the route template", async () => {
    const t = await start(b);
    await t.open("/react");
    await t.page.click("#to-crash");
    await t.page.click("#crash");
    await t.page.waitForSelector("#fallback");
    const viewId = await t.traceId();
    const [own] = await t.eval<Seen[]>("e2e.seen");
    await t.flush();
    await t.leave();
    await t.collector.waitFor("both views", () => t.collector.views().length >= 2);
    const errors = t.collector.errors();
    expect(errors).toHaveLength(1);
    const [error] = errors;
    expect(error).toMatchObject({ cls: "TypeError", msg: own.message, h: false, vid: viewId, rt: "/react/crash", tg: { area: "pricing" } });
    expect(fnOf(error.fr![0])).toBe("PriceTag");
    expectAt(bundleOf("react"), error.fr![0], "price.amount.toFixed(2)");
    expectReadFrom(error);
    expect(error.bc!.map((c) => [c.k, c.m])).toEqual([
      ["click", "a#to-crash.nav-link"],
      ["nav", "/react → /react/crash"],
      ["click", "button#crash.btn.danger"],
    ]);
    expect(t.collector.views().find((v) => v.id === viewId)!.ec).toBe(1);
  });
});
