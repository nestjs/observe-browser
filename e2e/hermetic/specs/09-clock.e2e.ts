/**
 * 9. Clock: the collector's `serverTime` says this browser's clock is off.
 * From the first reply the SDK knows the offset, and times what it sends on
 * the corrected clock - views' `at`, errors' `at`, and the UUIDv7 ids it
 * mints from then on (the API looks a trace up by the time in its id) - and
 * the session keeps it, so the next page starts corrected.
 */
import { expect, it } from "vitest";
import { forEachBrowser, mintedAt, start } from "../harness/fixture";

const SKEW = 3_600_000; // the server's clock is an hour ahead of the browser's
const near = (actual: number, expected: number, slack = 1500) => {
  expect(Math.abs(actual - expected), `${new Date(actual).toISOString()} vs ${new Date(expected).toISOString()}`).toBeLessThanOrEqual(slack);
};

forEachBrowser("clock", (b) => {
  it("corrects the next views' and errors' times by the serverTime offset, and keeps it for the session", async () => {
    const t = await start(b);
    t.collector.defaults.clockOffsetMs = SKEW;
    const loadAt = Date.now();
    await t.open("/");
    const loadId = await t.traceId();
    await t.eval(`e2e.observe.captureError(new Error("before the offset"))`);
    await t.flush();
    const [first] = await t.collector.waitFor("the first error", () => (t.collector.errors().length ? t.collector.errors() : undefined));
    // Timed before any reply: the browser's own clock.
    near(Date.parse(first.at), Date.now(), 3000);
    const session = (await t.session())!;
    near(session.off!, SKEW, 1000);

    const pushAt = Date.now();
    await t.eval(`e2e.navigate("/orders/1")`);
    const pushId = await t.traceId();
    await t.eval(`e2e.observe.captureError(new Error("after the offset"))`);
    const errorAt = Date.now();
    await t.eval(`e2e.navigate("/orders/2")`);
    await t.flush();
    const views = await t.collector.waitFor("the load and push views", () => t.collector.views().length >= 2 && t.collector.views());
    const [load, push] = views;
    // Minted before the offset was known, the load view's id keeps the browser's time;
    // its `at`, written when it is sent, is corrected.
    expect(load.id).toBe(loadId);
    near(mintedAt(load.id), loadAt);
    near(Date.parse(load.at), loadAt + SKEW);
    // Minted after: both corrected.
    expect(push.id).toBe(pushId);
    near(mintedAt(push.id), pushAt + SKEW);
    near(Date.parse(push.at), pushAt + SKEW);
    const second = t.collector.errors()[1];
    near(Date.parse(second.at), errorAt + SKEW);

    // The next page of the session is corrected from its start. (A
    // navigation, not a reload: Playwright's WebKit crashes leaving a page
    // reloaded after a pushState, with or without the SDK.)
    const reloadAt = Date.now();
    await t.open("/next-page");
    const nextId = await t.traceId();
    near(mintedAt(nextId), reloadAt + SKEW, 3000);
    await t.leave();
    const next = await t.collector.waitFor("the next page's view", () => t.collector.views().find((v) => v.id === nextId));
    near(Date.parse(next.at), reloadAt + SKEW, 3000);
  });
});
