/**
 * 5. Consent: with `consent: "pending"` nothing leaves the page - no beacon,
 * no session in storage - until `observe.consent(true)`, which sends what
 * was held; after `observe.consent(false)` nothing is ever sent again.
 *
 * "Nothing" is checked where it would show: the page's own log of every
 * sendBeacon and fetch to the ingest endpoint (kept in sessionStorage, so it
 * outlives the page), after every way the SDK sends has been given its
 * chance - `flush()`, a pagehide while the page stays, and leaving it.
 */
import { expect, it } from "vitest";
import { forEachBrowser, start, STORAGE_KEY, until, type Run } from "../harness/fixture";

/** Every send path, while the page stays: flush(), then the SDK's pagehide handler. */
async function tryEverySend(t: Run) {
  await t.flush();
  await t.eval(`dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }))`);
}

/** Activity worth sending: a crumb, a request, two errors, a closed view. */
async function act(t: Run) {
  await t.tap("warn");
  await t.requests([{ via: "fetch", url: "/api/orders/1" }]);
  await t.tap("capture");
  await t.tap("throw");
  await until("the uncaught error", () => t.eval<boolean>(`e2e.seen.some((s) => s.kind === "error")`));
  await t.tap("navigate");
}

forEachBrowser("consent", (b) => {
  it("sends nothing while consent is pending, then what it held once granted", async () => {
    const t = await start(b, { options: { consent: "pending" } });
    await t.open("/");
    const loadId = await t.traceId();
    await act(t);
    await tryEverySend(t);
    expect(await t.transport()).toEqual([]);
    expect(t.collector.received).toEqual([]);
    expect(await t.session(), "no session stored before consent").toBeNull();

    await t.eval("e2e.observe.consent(true)");
    // Sent by the SDK's own timer, not a flush() of the test's.
    const errors = await t.collector.waitFor("the held errors", () => t.collector.errors().length >= 2 && t.collector.errors());
    const load = await t.collector.waitFor("the held load view", () => t.collector.views().find((v) => v.id === loadId));
    expect(errors.map((e) => [e.cls, e.h])).toEqual([
      ["TypeError", true],
      ["TypeError", false],
    ]);
    expect(errors[0].bc!.map((c) => c.k)).toEqual(["fetch", "click", "console", "fetch", "click"]);
    expect(load.t!.map((s) => s.n)).toEqual(["GET /api/boot", "GET /api/orders/:id"]);
    const session = await t.session();
    expect(session?.id).toBe(t.collector.accepted()[0].sid);
  });

  it("never sends anything after consent(false), and drops what it held", async () => {
    const t = await start(b, { options: { consent: "pending" } });
    await t.open("/");
    await act(t);
    await t.eval("e2e.observe.consent(false)");
    await t.tap("capture");
    await t.eval(`e2e.navigate("/after")`);
    await tryEverySend(t);
    await t.leave();
    expect(await t.transport()).toEqual([]);
    expect(t.collector.received).toEqual([]);
    expect(await t.eval(`sessionStorage.getItem(${JSON.stringify(STORAGE_KEY)})`)).toBeNull();
  });

  it("stops at consent(false) after sending under consent, and forgets the session", async () => {
    const t = await start(b);
    await t.open("/");
    await t.tap("capture");
    await t.flush();
    await t.collector.waitFor("the first error", () => t.collector.errors().length === 1);
    expect(await t.session()).not.toBeNull();
    const sent = (await t.transport()).length;

    await t.eval("e2e.observe.consent(false)");
    await act(t);
    await tryEverySend(t);
    await t.leave();
    expect((await t.transport()).length).toBe(sent);
    expect(t.collector.received).toHaveLength(sent);
    expect(await t.session()).toBeNull();
  });

  it("sends only what happens after a later consent(true), never what consent(false) dropped", async () => {
    const t = await start(b, { options: { consent: "pending" } });
    await t.open("/");
    const firstId = await t.traceId();
    await act(t);
    await t.eval("e2e.observe.consent(false)");
    await t.eval("e2e.observe.consent(true)");
    // The views consent(false) dropped stay dropped; the next one is recorded.
    await t.eval(`e2e.navigate("/granted")`);
    await t.eval(`e2e.observe.captureError(new Error("after consent"))`);
    await t.flush();
    await t.leave();
    await t.collector.waitFor("the error after consent", () => t.collector.errors().length >= 1);
    await t.collector.waitFor("the view after consent, sent on pagehide", () => t.collector.views().length >= 1);
    // Its trail starts at the grant: the navigation after it, nothing from before.
    expect(t.collector.errors().map((e) => [e.msg, e.bc?.map((c) => [c.k, c.m])])).toEqual([
      ["after consent", [["nav", "/orders/:id → /granted"]]],
    ]);
    expect(t.collector.views().map((v) => [v.nav, v.rt, v.ec])).toEqual([["push", "/granted", 1]]);
    expect(t.collector.views().map((v) => v.id)).not.toContain(firstId);
  });
});
