import { client } from "../client";
import {
  createHarness,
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

afterEach(() => {
  stop();
  delete (globalThis as any).Zone;
  document.body.innerHTML = "";

  Object.defineProperty(document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
});

describe("the view of a return", () => {
  const becomes = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", {
      value: state,
      configurable: true,
    });

    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("is not started by what a page does while hidden, or by a history call alone", async () => {
    start();
    becomes("hidden");
    expect(h.views()).toHaveLength(1);

    // As the tab goes: a router saves its scroll position, an analytics
    // library sends its own request, a poll runs on, something fails.
    history.replaceState({ scroll: 10 }, "", location.href);
    await fetch("/api/analytics");
    client.captureError(new Error("while hidden"));
    window.dispatchEvent(new Event("pagehide"));

    // Shown again, and a router's bookkeeping alone: still no view.
    becomes("visible");
    history.replaceState({ scroll: 20 }, "", location.href);
    history.pushState(null, "", location.href + "?tab=2");
    becomes("hidden");
    expect(h.views()).toHaveLength(1);

    // The error went all the same, in the view it happened in.
    expect(h.errors().map((e) => [e.msg, e.vid])).toEqual([
      ["while hidden", h.views()[0].id],
    ]);

    // The user is back and the page does something: now there is one.
    becomes("visible");
    await fetch("/api/orders/1");
    becomes("hidden");

    expect(h.views().map((v) => [v.nav, v.t?.map((s) => s.n)])).toEqual([
      ["load", undefined],
      ["back", ["GET /api/orders/:id"]],
    ]);
  });

  it("is started by a click, which then has a view to be a span of", async () => {
    document.body.innerHTML = '<button id="pay">Pay</button>';
    start();
    becomes("hidden");
    becomes("visible");
    document.querySelector("button")!.click();
    client.captureError(new Error("after the click"));
    becomes("hidden");
    expect(h.views().map((v) => v.nav)).toEqual(["load", "back"]);

    expect(h.errors()[0]).toMatchObject({
      vid: h.views()[1].id,
      bc: [{ k: "click", m: "button#pay" }],
    });
  });
});
