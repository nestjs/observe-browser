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

describe("under zone.js", () => {
  /** A stand-in for zone.js: only `Zone.root.run`, and whether code is running inside it. */
  function fakeZone() {
    const zone = { depth: 0 };

    (globalThis as any).Zone = {
      root: {
        run<T>(fn: () => T): T {
          zone.depth++;

          try {
            return fn();
          } finally {
            zone.depth--;
          }
        },
      },
    };

    return zone;
  }

  it("registers its timers and listeners in the root zone, where Angular does not look", async () => {
    const zone = fakeZone();

    const outside: Record<string, boolean[]> = {
      interval: [],
      timeout: [],
      listener: [],
    };

    const nativeInterval = globalThis.setInterval;
    const nativeTimeout = globalThis.setTimeout;

    vi.spyOn(globalThis, "setInterval").mockImplementation(((
      ...args: Parameters<typeof setInterval>
    ) => {
      outside.interval.push(zone.depth > 0);
      return nativeInterval(...args);
    }) as typeof setInterval);

    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      ...args: Parameters<typeof setTimeout>
    ) => {
      outside.timeout.push(zone.depth > 0);
      return nativeTimeout(...args);
    }) as typeof setTimeout);

    for (const target of [window, document]) {
      const add = target.addEventListener.bind(target) as (
        ...args: any[]
      ) => void;

      vi.spyOn(target, "addEventListener").mockImplementation(
        (...args: any[]) => {
          outside.listener.push(zone.depth > 0);
          return add(...args);
        },
      );
    }

    start();
    expect(outside.interval).toEqual([true]);
    expect(outside.listener.length).toBeGreaterThan(5);
    expect(outside.listener.every(Boolean)).toBe(true);

    // What an application sets off from inside Angular's zone: a route
    // change (its settle timer), a request (its continuation), an XHR.
    outside.timeout.length = 0;
    history.pushState(null, "", "/orders/1");
    expect(outside.timeout).toEqual([true]);

    const xhrListener: boolean[] = [];
    const add = XMLHttpRequest.prototype.addEventListener;

    vi.spyOn(XMLHttpRequest.prototype, "addEventListener").mockImplementation(
      function (this: XMLHttpRequest, ...args: any[]) {
        if (args[0] == "readystatechange") xhrListener.push(zone.depth > 0);
        return (add as any).apply(this, args);
      },
    );

    const xhr = new XMLHttpRequest();

    xhr.open("GET", "/api/orders/1");

    try {
      xhr.send();
    } catch {
      // jsdom has nowhere to send it; the listener was added before that.
    }

    expect(xhrListener).toEqual([true]);
  });

  it("is the same SDK without a zone", () => {
    start();
    client.captureError(new Error("x"));
    h.hide();
    expect(h.errors()).toHaveLength(1);
  });
});
