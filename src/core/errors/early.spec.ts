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

describe("errors captured before init", () => {
  it("are kept, ten at most, and reported once it runs", () => {
    for (let i = 0; i < 12; i++)
      client.captureError(new Error(`early ${i}`), {
        handled: i == 0 ? false : true,
        tags: { i },
      });

    expect(h.beacons).toEqual([]);
    start();
    h.hide();

    expect(h.errors().map((e) => [e.msg, e.h, e.tg])).toEqual(
      Array.from({ length: 10 }, (_, i) => [
        `early ${i}`,
        i != 0,
        { i: String(i) },
      ]),
    );

    // The unhandled one makes the load a crashed one, as it would have.
    expect(h.crashes()).toHaveLength(1);
  });

  it("are not reported by an init that is switched off, and are forgotten when the SDK is torn down", () => {
    client.captureError(new Error("early"));
    start({ enabled: false });
    client.captureError(new Error("still early"));
    stop();
    h = createHarness();
    start();
    h.hide();
    expect(h.errors()).toEqual([]);
  });
});
