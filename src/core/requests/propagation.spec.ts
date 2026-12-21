import { client } from "../client";
import {
  createHarness,
  ENDPOINT,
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

describe("trace propagation", () => {
  it("adds traceparent and tracestate to same-origin requests and records the span", async () => {
    start();
    await h.advance(220);

    const viewId = client.currentTraceId()!;

    await fetch("/api/orders/42?token=secret");
    await h.advance(0);

    const headers = h.calls[0].headers;
    const traceparent = headers.get("traceparent")!;

    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(traceparent.split("-")[1]).toBe(viewId.replace(/-/g, ""));
    expect(headers.get("tracestate")).toBe("observe=b1");
    h.hide();

    expect(h.views()[0].t).toEqual([
      {
        n: "GET /api/orders/:id",
        s: traceparent.split("-")[2],
        so: 220,
        d: 0,
        sc: 200,
        m: "GET",
        h: "localhost:3000",
        p: 1,
      },
    ]);
  });

  it("leaves cross-origin requests alone unless they are targets, and keeps the page's own origin", async () => {
    start({
      tracePropagationTargets: [
        "https://api.example.com",
        /^https:\/\/cdn\.example\.com\//,
      ],
    });

    await fetch("https://other.example.org/x");
    await fetch("https://api.example.com/orders/1", { method: "post" });
    await fetch("https://cdn.example.com/a");
    await fetch("/same-origin");

    // The list adds to the page's own origin: an app that lists only its
    // API keeps the headers on its same-origin calls.
    expect(h.calls.map((c) => c.headers.get("traceparent") !== null)).toEqual([
      false,
      true,
      true,
      true,
    ]);

    expect(h.calls.map((c) => c.headers.has("tracestate"))).toEqual([
      false,
      true,
      true,
      true,
    ]);

    h.hide();

    expect(h.views()[0].t!.map((s) => [s.m, s.h, s.p])).toEqual([
      ["GET", "other.example.org", 0],
      ["POST", "api.example.com", 1],
      ["GET", "cdn.example.com", 1],
      ["GET", "localhost:3000", 1],
    ]);
  });

  it("sends the trace headers nowhere with an empty list", async () => {
    start({ tracePropagationTargets: [] });

    await fetch("/same-origin");
    await fetch("https://api.example.com/orders/1");

    expect(h.calls.map((c) => c.headers.has("traceparent"))).toEqual([
      false,
      false,
    ]);

    h.hide();

    expect(h.views()[0].t!.map((s) => [s.h, s.p])).toEqual([
      ["localhost:3000", 0],
      ["api.example.com", 0],
    ]);
  });

  it("keeps an existing traceparent and records the span under its trace id", async () => {
    start();

    const otel = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    await fetch("/api/x", {
      headers: { traceparent: otel, tracestate: "vendor=1" },
    });

    expect(h.calls[0].headers.get("traceparent")).toBe(otel);

    // Not a UUIDv7: no marker, so the agent will not adopt it by default.
    expect(h.calls[0].headers.get("tracestate")).toBe("vendor=1");
    h.hide();

    expect(h.views()[0].t![0]).toMatchObject({
      s: "00f067aa0ba902b7",
      tr: "4bf92f3577b34da6a3ce929d0e0e4736",
      p: 1,
    });
  });

  it("marks an existing UUIDv7 traceparent with observe=b1, first in the list", async () => {
    start();

    const v7 = "0192f3a17c4e7b219a3d5f0e2c8b1a44";

    await fetch("/api/x", {
      headers: {
        traceparent: `00-${v7}-1111111111111111-01`,
        tracestate: "a=1,observe=old,b=2",
      },
    });

    expect(h.calls[0].headers.get("tracestate")).toBe("observe=b1,a=1,b=2");
  });

  it("caps tracestate at 32 members", async () => {
    start();

    const many = Array.from({ length: 40 }, (_, i) => `k${i}=v`).join(",");

    await fetch("/api/x", { headers: { tracestate: many } });

    const members = h.calls[0].headers.get("tracestate")!.split(",");

    expect(members).toHaveLength(32);
    expect(members[0]).toBe("observe=b1");
  });

  it("merges a Request's own headers with the trace headers", async () => {
    start();

    await fetch(
      new Request("http://localhost:3000/api/r", { headers: { "x-app": "1" } }),
    );

    expect(h.calls[0].headers.get("x-app")).toBe("1");
    expect(h.calls[0].headers.get("traceparent")).toMatch(/^00-/);
  });

  it("names a relative URL as the browser resolves it, against the page's <base>", async () => {
    // Every Angular app has `<base href="/">`: at /detail/12, `api/heroes/12`
    // is /api/heroes/12.
    const base = document.createElement("base");

    base.href = "/";
    document.head.prepend(base);

    try {
      history.replaceState(null, "", "/detail/12");
      start();

      await fetch("api/heroes/12");
      await h.advance(0);
      h.hide();
    } finally {
      base.remove();
    }

    expect(h.views()[0].t).toMatchObject([{ n: "GET /api/heroes/:id" }]);
  });

  it("never instruments its own endpoint or ignoreUrls", async () => {
    start({ ignoreUrls: ["/health"] });
    await fetch(`${ENDPOINT}/browser/v1/other`);
    await fetch("/health");
    h.hide();
    expect(h.views()[0].t).toBeUndefined();
    expect(h.calls[0].headers.get("traceparent")).toBeNull();
  });

  it("behind a first-party proxy at the site's own origin, leaves the page's calls the page's", async () => {
    start({ endpoint: location.origin });
    await fetch("/api/orders");
    await fetch(`${location.origin}/browser/v1/pk_other`);
    expect(h.calls[0].headers.get("traceparent")).toMatch(/^00-/);
    expect(h.calls[1].headers.get("traceparent")).toBeNull();
  });

  it("never throws into the page", async () => {
    start();

    await expect(fetch("http://[invalid", {})).resolves.toBeInstanceOf(
      Response,
    );
  });
});
