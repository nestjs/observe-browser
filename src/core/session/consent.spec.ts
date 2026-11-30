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

describe("consent pending", () => {
  it("puts no trace header on a request, and records it all the same", async () => {
    start({ consent: "pending" });
    await fetch("/api/orders/1");
    expect(h.calls[0].headers.get("traceparent")).toBeNull();
    expect(h.calls[0].headers.get("tracestate")).toBeNull();
    client.consent(true);
    await fetch("/api/orders/2");

    expect(h.calls[1].headers.get("traceparent")).toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );

    h.hide();

    expect(h.views()[0].t!.map((s) => [s.n, s.p])).toEqual([
      ["GET /api/orders/:id", 0],
      ["GET /api/orders/:id", 1],
    ]);
  });
});
