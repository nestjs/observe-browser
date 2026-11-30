/**
 * 13. Error context: the cause chain as each engine
 * traces it, masked and cut; the page's URL when the error happened; the
 * referrer, as a resource; and on every frame the debug id the bundle's
 * build injected (`observe-browser sourcemaps inject`, the installed bin),
 * found from what the bundle registered as it ran.
 */
import { expect, it } from "vitest";
import { bundleOf, CANARY, debugIdOf, forEachBrowser, start, until, type Run } from "../harness/fixture";
import type { WireError } from "../harness/collector";
import { MASKED } from "../harness/validate";

type Seen = { kind: string; name?: string; message?: string; stack?: string };
const seenOf = (t: Run) => t.eval<Seen[]>("e2e.seen");
/** V8 names a listener's frame by its receiver too (`HTMLButtonElement.chargeCard`). */
const fnOf = (f: { fn: string }) => f.fn.replace(/^[A-Z]\w*\./, "");
const masked = (s?: string) => s?.replaceAll(`token=${CANARY}`, `token=${MASKED}`);
const framesOf = (e: WireError) => [...(e.fr || []), ...(e.cz || []).flatMap((c) => c.fr || [])];

/** The frame's line is the bundle's line with `snippet`. */
function expectAt(frame: { l: number; c: number }, snippet: string) {
  const line = bundleOf("plain").split("\n")[frame.l - 1] ?? "";
  expect(line, `line ${frame.l} of the bundle`).toContain(snippet);
  expect(frame.c).toBeLessThanOrEqual(line.length + 1);
}

forEachBrowser("error context", (b) => {
  it("sends the cause chain as the engine traced it, with the bundle's debug id on every frame, and the page's URL", async () => {
    const t = await start(b);
    await t.open(`/checkout?coupon=SPRING&password=${CANARY}`);
    await t.tap("cause");
    const seen = await seenOf(t);
    await t.flush();
    const [error] = await t.collector.waitFor("the error", () => t.collector.errors().length && t.collector.errors());
    const own = (kind: string) => seen.find((s) => s.kind === kind)!;

    expect(error).toMatchObject({ cls: "Error", msg: "checkout failed", h: true });
    expect(error.st).toBe(masked(own("cause").stack));
    // Nearest cause first, each with the engine's own words and stack, masked and cut to 2 KiB.
    expect(error.cz!.map((c) => [c.cls, c.msg])).toEqual([
      ["Error", "payment step failed"],
      ["TypeError", own("cause.2").message],
    ]);
    expect(error.cz![0].st).toBe(masked(own("cause.1").stack)!.slice(0, 2048));
    expect(error.cz![1].st).toBe(masked(own("cause.2").stack)!.slice(0, 2048));
    expect(fnOf(error.cz![1].fr![0])).toBe("renderOrder");
    expectAt(error.cz![1].fr![0], "order.customer.id");
    expect(fnOf(error.cz![0].fr![0])).toBe("chargeCard");
    expectAt(error.cz![0].fr![0], 'new Error("payment step failed"');
    // Every frame is in the bundle, which registered its id as it ran.
    const frames = framesOf(error);
    expect(frames.length).toBeGreaterThanOrEqual(4);
    for (const f of frames) expect(f.di).toBe(debugIdOf("plain"));

    expect(error.url).toBe(`/checkout?coupon=SPRING&password=${MASKED}`);
    // Opened directly: no referrer.
    expect(error).not.toHaveProperty("ref");
  });

  it("starts the frames of an error of a class of its own at the function that made it, in every engine", async () => {
    const t = await start(b);
    await t.open("/checkout");
    await t.tap("declined");
    const seen = await seenOf(t);
    await t.flush();
    const [error] = await t.collector.waitFor("the error", () => t.collector.errors().length && t.collector.errors());

    expect(error).toMatchObject({ cls: "DeclinedError", msg: "card declined", h: true });
    // The stack goes as the engine wrote it, constructors and all where it has them (Firefox).
    expect(error.st).toBe(masked(seen.find((s) => s.kind === "declined")!.stack));
    // The frames start where the error was made: no engine's top frame is a constructor.
    expect(fnOf(error.fr![0])).toBe("declineCard");
    expectAt(error.fr![0], 'new DeclinedError("card declined")');
    expect(error.fr!.map((f) => f.fn)).not.toContain("AppError");
    expect(error.fr!.map((f) => f.fn)).not.toContain("DeclinedError");
  });

  it("sends the referrer as a path for this origin, and an uncaught error's frames with the debug id", async () => {
    const t = await start(b);
    await t.open(`/orders/8812?token=${CANARY}`);
    // A link to the next page, as a visitor follows one.
    await t.page.evaluate(`location.href = "/checkout"`);
    await t.page.waitForURL(`${t.origin}/checkout`);
    await t.page.waitForFunction("window.__e2eReady === true && window.__e2eSettled === true");
    await t.tap("throw");
    await until("the uncaught error", async () => (await seenOf(t)).some((s) => s.kind === "error"));
    await t.flush();
    const error = await t.collector.waitFor("the uncaught error", () => t.collector.errors().find((e) => !e.h));
    // The page it came from, by path: its query (and the token in it) left behind.
    expect(error.ref).toBe("/orders/8812");
    expect(error.url).toBe("/checkout");
    expect(error.fr!.length).toBeGreaterThanOrEqual(2);
    for (const f of error.fr!) expect(f.di).toBe(debugIdOf("plain"));
    expect(error).not.toHaveProperty("cz");
  });
});
