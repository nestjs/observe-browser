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

afterEach(() => stop());

describe("viewSampleRate", () => {
  it("leaves a view out: none of it is sent but its errors, and its requests carry the unsampled flags", async () => {
    const seen: unknown[] = [];

    start({
      viewSampleRate: (view) => {
        seen.push(view);
        return view.route.startsWith("/admin") ? 0 : 1;
      },
    });

    history.pushState(null, "", "/admin/users?token=t");

    const admin = client.currentTraceId();

    await fetch("/api/users");
    client.captureError(new Error("on a view left out"));
    history.pushState(null, "", "/home");
    await fetch("/api/home");
    await h.advance(10);
    h.hide();

    expect(seen).toEqual([
      { route: "/", url: "/", navigation: "load" },
      {
        route: "/admin/users",
        url: "/admin/users?token=%5BREDACTED%5D",
        navigation: "push",
      },
      { route: "/home", url: "/home", navigation: "push" },
    ]);

    expect(h.views().map((v) => v.rt)).toEqual(["/", "/home"]);

    expect(h.views()[1].t).toEqual([
      expect.objectContaining({ n: "GET /api/home" }),
    ]);

    expect(h.errors().map((e) => [e.msg, e.vid])).toEqual([
      ["on a view left out", admin],
    ]);

    expect(h.calls.map((c) => c.headers.get("traceparent")!.slice(-2))).toEqual(
      ["00", "01"],
    );
  });

  it("takes a number, and keeps a view its function throws for", () => {
    start({ viewSampleRate: 0 });

    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("uncaught"),
        message: "uncaught",
      }),
    );

    h.hide();
    expect(h.views()).toEqual([]);
    expect(h.errors()).toHaveLength(1);

    // Its load view left out, the load sends no crash entry.
    expect(h.crashes()).toEqual([]);

    stop();
    h = createHarness();

    start({
      viewSampleRate: () => {
        throw new Error("a bug in the app's sampler");
      },
    });

    h.hide();
    expect(h.views()).toHaveLength(1);
  });

  it("decides nothing for an unsampled session, which sends nothing", () => {
    const sampler = vi.fn(() => 1);

    start({ sampleRate: 0, viewSampleRate: sampler });
    h.hide();
    expect(sampler).toHaveBeenCalledTimes(0);
    expect(h.views()).toEqual([]);
  });
});
