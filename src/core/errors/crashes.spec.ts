import { client } from "../client";
import {
  createHarness,
  json,
  start,
  stop,
  type Harness,
} from "../../../test/harness";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => stop());

describe("crash entries", () => {
  const uncaught = (message: string) =>
    window.dispatchEvent(
      new ErrorEvent("error", { error: new TypeError(message), message }),
    );

  it("counts a page load with an unhandled error once, before errorSampleRate and beforeSend", async () => {
    start({
      errorSampleRate: 0,
      beforeSend: (event) => (event.type == "error" ? null : event),
    });

    const lid = client.currentTraceId();

    await h.advance(50);
    uncaught("first");

    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: new RangeError("second"),
      }),
    );

    uncaught("third");
    await h.advance(6000);

    // The crash goes on the next flush, as errors do; none of the errors do.
    expect(h.crashes()).toEqual([{ lid, at: expect.any(String) }]);
    expect(h.errors()).toEqual([]);
    h.hide();

    const [load] = h.views();

    expect(load.id).toBe(lid);

    // The load view's start, as its view says it.
    expect(h.crashes()).toEqual([{ lid, at: load.at }]);
  });

  it("counts none for handled or ignored errors", () => {
    start({
      ignoreErrors: ["ResizeObserver loop"],
      ignoreUrls: [/^chrome-extension:/],
    });

    client.captureError(new Error("handled"));
    uncaught("ResizeObserver loop limit exceeded");

    const ext = new Error("from an extension");

    ext.stack =
      "Error: from an extension\n    at chrome-extension://abc/content.js:1:1";

    window.dispatchEvent(
      new ErrorEvent("error", { error: ext, message: ext.message }),
    );

    h.hide();
    expect(h.errors().map((e) => e.msg)).toEqual(["handled"]);
    expect(h.crashes()).toEqual([]);
  });

  it("files a crash under the page load from any of its views, a bfcache restore's too", () => {
    start();

    const lid = client.currentTraceId();

    history.pushState(null, "", "/orders/1");

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );

    uncaught("on a restored page");
    h.hide();
    expect(h.views().map((v) => v.nav)).toEqual(["load", "push", "back"]);
    expect(h.crashes()).toEqual([{ lid, at: h.views()[0].at }]);
    expect(h.errors()[0].vid).toBe(h.views()[2].id);
  });

  it("counts a reload, and leaves out a document loaded by back/forward, which the API counts as no load", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { type: "reload", loadEventEnd: 10 } as unknown as PerformanceEntry,
    ]);

    start();
    uncaught("after a reload");
    h.hide();
    expect(h.crashes()).toHaveLength(1);

    stop();
    h = createHarness();

    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { type: "back_forward", loadEventEnd: 10 } as unknown as PerformanceEntry,
    ]);

    start();
    uncaught("after back");
    h.hide();
    expect(h.errors()).toHaveLength(1);
    expect(h.crashes()).toEqual([]);
  });

  it("still counts the load's first unhandled error past the page's 100", () => {
    start();

    for (let i = 0; i < 100; i++)
      client.captureError(new Error(`handled ${i}`));

    uncaught("the 101st");
    uncaught("the 102nd");
    h.hide();
    expect(h.errors()).toHaveLength(100);
    expect(h.crashes()).toHaveLength(1);
  });

  it("sends none for an unsampled session, or after consent(false)", () => {
    start({ sampleRate: 0 });
    uncaught("unsampled");
    h.hide();
    expect(h.crashes()).toEqual([]);

    stop();
    h = createHarness();
    start({ consent: "pending" });
    uncaught("held, then dropped");
    client.consent(false);
    client.consent(true);
    uncaught("after the drop");
    h.hide();
    expect(h.crashes()).toEqual([]);
    expect(h.errors().map((e) => e.msg)).toEqual(["after the drop"]);
  });

  it("retries a crash entry after a network error, as an error: the API stores one per load", async () => {
    start();

    let fail = true;

    h.reply = () => {
      if (fail) throw new TypeError("Failed to fetch");
      return json({ ok: true });
    };

    uncaught("offline");
    await client.flush();
    fail = false;
    await h.advance(15_000);

    expect(
      h.posts.map((p) => [p.body.crashes.length, p.body.errors.length]),
    ).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });
});
