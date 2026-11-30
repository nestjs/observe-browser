import {
  createHarness,
  start,
  stop,
  type Harness,
} from "../../../test/harness";

const vitals = vi.hoisted(() => ({
  callbacks: {} as Record<string, (metric: any) => void>,
  options: [] as unknown[],
}));

vi.mock("web-vitals/attribution", () => {
  const subscribe =
    (name: string) => (cb: (metric: any) => void, opts: unknown) => {
      vitals.callbacks[name] = cb;
      vitals.options.push(opts);
    };

  return {
    onLCP: subscribe("LCP"),
    onFCP: subscribe("FCP"),
    onTTFB: subscribe("TTFB"),
    onINP: subscribe("INP"),
    onCLS: subscribe("CLS"),
  };
});

const metric = (
  name: string,
  value: number,
  extra: Record<string, unknown> = {},
) => ({
  name,
  value,
  entries: [],
  navigationType: "navigate",
  ...extra,
});

let h: Harness;

beforeEach(() => {
  h = createHarness();
  vitals.callbacks = {};
  vitals.options = [];
});

afterEach(() => stop());

describe("web vitals", () => {
  it("subscribes to every metric with all changes and soft navigations, naming targets as breadcrumbs do", () => {
    start();

    expect(Object.keys(vitals.callbacks).sort()).toEqual([
      "CLS",
      "FCP",
      "INP",
      "LCP",
      "TTFB",
    ]);

    for (const o of vitals.options) {
      expect(o).toEqual({
        reportAllChanges: true,
        reportSoftNavs: true,
        generateTarget: expect.any(Function),
      });
    }

    const { generateTarget } = vitals.options[0] as {
      generateTarget: (n: Node | null) => string | undefined;
    };

    document.body.innerHTML = `<form id="checkout"><button class="btn pay">Pay</button></form>`;

    expect(generateTarget(document.querySelector("button"))).toBe(
      "form#checkout>button.btn.pay",
    );

    // What it cannot name is left to web-vitals' own selector.
    expect(
      generateTarget(document.querySelector("button")!.firstChild),
    ).toBeUndefined();

    expect(generateTarget(null)).toBeUndefined();
  });

  it("puts each vital on the view it belongs to", async () => {
    start();
    await h.advance(1000);
    history.pushState(null, "", "/second");
    await h.advance(500);

    // Reported after the navigation, measured before it.
    vitals.callbacks.LCP(metric("LCP", 1840.4));
    vitals.callbacks.FCP(metric("FCP", 910));
    vitals.callbacks.TTFB(metric("TTFB", 180));

    vitals.callbacks.CLS(
      metric("CLS", 0.041234, { entries: [{ startTime: 300 }] }),
    );

    vitals.callbacks.INP(
      metric("INP", 96.4, { entries: [{ startTime: 1200 }] }),
    );

    vitals.callbacks.INP(metric("INP", 40, { entries: [{ startTime: 1300 }] }));

    // The browser's own soft-navigation report for /second.
    vitals.callbacks.LCP(
      metric("LCP", 700, {
        navigationType: "soft-navigation",
        navigationStartTime: 990,
      }),
    );

    h.hide();

    const [load, second] = h.views();

    expect(load.vit).toEqual({ lcp: 1840, fcp: 910, ttfb: 180, cls: 0.0412 });
    expect(second.vit).toEqual({ inp: 96, lcp: 700 });
  });

  it("drops a vital for a view already sent", async () => {
    start();
    await h.advance(100);
    history.pushState(null, "", "/b");
    h.hide();
    vitals.callbacks.INP(metric("INP", 300, { entries: [{ startTime: 50 }] }));
    vitals.callbacks.LCP(metric("LCP", 2000));
    history.pushState(null, "", "/c");
    h.hide();

    expect(h.views().map((v) => v.vit)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});
