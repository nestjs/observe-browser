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

describe("a request of a view already sent", () => {
  const becomes = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", {
      value: state,
      configurable: true,
    });

    document.dispatchEvent(new Event("visibilitychange"));
  };

  const flags = (i: number) => h.calls[i].headers.get("traceparent")!.slice(-2);

  it("goes out flagged unsampled while the tab is hidden: its span will exist nowhere", async () => {
    start();
    await fetch("/api/orders/1");
    becomes("hidden");
    await fetch("/api/poll");
    expect([flags(0), flags(1)]).toEqual(["01", "00"]);

    // Back, and recorded again in the view of the return.
    becomes("visible");
    await fetch("/api/orders/2");
    expect(flags(2)).toBe("01");
    becomes("hidden");

    expect(h.views().map((v) => v.t?.map((s) => s.n))).toEqual([
      ["GET /api/orders/:id"],
      ["GET /api/orders/:id"],
    ]);
  });

  it("starts no view of a return with viewOnReturn: false, and says unsampled from then on", async () => {
    start({ viewOnReturn: false });
    becomes("hidden");
    becomes("visible");
    await fetch("/api/orders/1");
    client.captureError(new Error("after the return"));
    becomes("hidden");
    expect(h.views()).toHaveLength(1);
    expect(h.views()[0].t).toBeUndefined();
    expect(flags(0)).toBe("00");

    // The error still goes, in the view that was sent.
    expect(h.errors().map((e) => e.vid)).toEqual([h.views()[0].id]);

    // The next route change is a view like any other.
    becomes("visible");
    history.pushState(null, "", "/next");
    await fetch("/api/orders/2");
    expect(flags(1)).toBe("01");
  });
});
