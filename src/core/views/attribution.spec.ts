import { attributionOf } from "./attribution";
import { client } from "../client";
import {
  createHarness,
  start,
  stop,
  type Harness,
} from "../../../test/harness";

const vitals = vi.hoisted(() => ({
  callbacks: {} as Record<string, (metric: any) => void>,
}));

vi.mock("web-vitals/attribution", () => {
  const subscribe = (name: string) => (cb: (metric: any) => void) => {
    vitals.callbacks[name] = cb;
  };

  return {
    onLCP: subscribe("LCP"),
    onFCP: subscribe("FCP"),
    onTTFB: subscribe("TTFB"),
    onINP: subscribe("INP"),
    onCLS: subscribe("CLS"),
  };
});

/** What web-vitals' attribution build reports, in the shapes of 6.x. */
const inp = (
  value: number,
  attribution: Record<string, unknown> = {},
  startTime = 50,
) => ({
  name: "INP",
  value,
  entries: [{ startTime }],
  navigationType: "navigate",
  attribution: {
    interactionTarget: "form#checkout>button.pay",
    interactionType: "pointer",
    inputDelay: 12.4,
    processingDuration: 820.2,
    presentationDelay: 39.6,
    longestScript: {
      entry: {
        sourceURL: "https://localhost:3000/assets/checkout-9a1b.js?v=3",
        sourceFunctionName: "onSubmit",
        invoker: "BUTTON#pay.onclick",
      },
      subpart: "processing-duration",
      intersectingDuration: 790.4,
    },
    ...attribution,
  },
});

const lcp = (attribution: Record<string, unknown> = {}) => ({
  name: "LCP",
  value: 2310,
  entries: [],
  navigationType: "navigate",
  attribution: {
    target: "main>img.hero",
    url: "https://cdn.example.com/img/hero.avif?w=1200&sig=abc",
    timeToFirstByte: 180.2,
    resourceLoadDelay: 420,
    resourceLoadDuration: 900.7,
    elementRenderDelay: 340,
    ...attribution,
  },
});

const cls = (value: number, target?: string, startTime = 50) => ({
  name: "CLS",
  value,
  entries: [{ startTime }],
  navigationType: "navigate",
  attribution: { largestShiftTarget: target, largestShiftValue: value },
});

describe("attributionOf (the wire's short keys)", () => {
  it("maps INP: target, type, phases and the longest script", () => {
    expect(attributionOf(inp(872) as never)).toEqual({
      el: "form#checkout>button.pay",
      it: "pointer",
      id: 12,
      pd: 820,
      pr: 40,
      // jsdom's page is http://localhost:3000: another origin keeps its origin.
      sc: {
        u: "https://localhost:3000/assets/checkout-9a1b.js",
        f: "onSubmit",
        d: 790,
      },
    });
  });

  it("names a script by its invoker when it has no function name, but never by a URL", () => {
    const scriptOf = (entry: Record<string, string>) =>
      (
        attributionOf(
          inp(300, {
            longestScript: { entry, intersectingDuration: 300 },
          }) as never,
        ) as any
      ).sc;

    expect(
      scriptOf({
        sourceURL: "http://localhost:3000/app.js",
        sourceFunctionName: "",
        invoker: "BUTTON#pay.onclick",
      }),
    ).toEqual({
      u: "/app.js",
      f: "BUTTON#pay.onclick",
      d: 300,
    });

    // A whole script's invoker is its URL, which `u` already is.
    expect(
      scriptOf({
        sourceURL: "http://localhost:3000/a.js?t=1",
        sourceFunctionName: "",
        invoker: "http://localhost:3000/a.js?t=1",
      }),
    ).toEqual({
      u: "/a.js",
      d: 300,
    });

    // An element's src inside an invoker is masked; a long name is cut to 128.
    expect(
      scriptOf({
        sourceURL: "",
        sourceFunctionName: "",
        invoker: "IMG[src=https://x.test/a.png?token=t].onload",
      }).f,
    ).toBe("IMG[src=https://x.test/a.png?token=%5BREDACTED%5D");

    expect(
      scriptOf({
        sourceURL: "",
        sourceFunctionName: "f".repeat(300),
        invoker: "",
      }).f,
    ).toHaveLength(128);
  });

  it("leaves out what the browser did not report", () => {
    const sparse = inp(40, {
      interactionTarget: "",
      interactionType: undefined,
      longestScript: undefined,
    });

    expect(attributionOf(sparse as never)).toEqual({ id: 12, pd: 820, pr: 40 });

    expect(JSON.stringify(attributionOf(sparse as never))).toBe(
      '{"id":12,"pd":820,"pr":40}',
    );
  });

  it("maps LCP, the resource's query stripped and a data: URL left out", () => {
    expect(attributionOf(lcp() as never)).toEqual({
      el: "main>img.hero",
      u: "https://cdn.example.com/img/hero.avif",
      ttfb: 180,
      rld: 420,
      rlt: 901,
      erd: 340,
    });

    expect(
      (
        attributionOf(
          lcp({ url: "http://localhost:3000/hero.jpg?v=2#x" }) as never,
        ) as any
      ).u,
    ).toBe("/hero.jpg");

    expect(
      (
        attributionOf(
          lcp({ url: "data:image/png;base64,iVBORw0KGgo=" }) as never,
        ) as any
      ).u,
    ).toBeUndefined();

    expect(
      attributionOf(
        lcp({ url: undefined, target: "h1.title" }) as never,
      ) as any,
    ).toEqual({
      el: "h1.title",
      ttfb: 180,
      rld: 420,
      rlt: 901,
      erd: 340,
    });
  });

  it("maps CLS to its largest shift's target, and nothing without one", () => {
    expect(attributionOf(cls(0.12, "div.promo-banner") as never)).toEqual({
      el: "div.promo-banner",
    });

    expect(attributionOf(cls(0) as never)).toBeUndefined();
  });

  it("has nothing for FCP, TTFB or a metric without attribution", () => {
    expect(
      attributionOf({
        name: "FCP",
        value: 1,
        attribution: { timeToFirstByte: 1 },
      } as never),
    ).toBeUndefined();

    expect(
      attributionOf({
        name: "TTFB",
        value: 1,
        attribution: { waitingDuration: 1 },
      } as never),
    ).toBeUndefined();

    expect(attributionOf({ name: "INP", value: 1 } as never)).toBeUndefined();
  });
});

describe("views[].va", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    vitals.callbacks = {};
  });

  afterEach(() => stop());

  it("puts each metric's attribution on the view beside its value", async () => {
    start();
    await h.advance(1000);
    vitals.callbacks.LCP(lcp());
    vitals.callbacks.INP(inp(872));
    vitals.callbacks.CLS(cls(0.12, "div.promo-banner"));

    vitals.callbacks.FCP({
      name: "FCP",
      value: 900,
      entries: [],
      navigationType: "navigate",
      attribution: {},
    });

    h.hide();

    const [view] = h.views();

    expect(view.vit).toEqual({ lcp: 2310, inp: 872, cls: 0.12, fcp: 900 });

    expect(view.va).toEqual({
      lcp: {
        el: "main>img.hero",
        u: "https://cdn.example.com/img/hero.avif",
        ttfb: 180,
        rld: 420,
        rlt: 901,
        erd: 340,
      },
      inp: {
        el: "form#checkout>button.pay",
        it: "pointer",
        id: 12,
        pd: 820,
        pr: 40,
        sc: {
          u: "https://localhost:3000/assets/checkout-9a1b.js",
          f: "onSubmit",
          d: 790,
        },
      },
      cls: { el: "div.promo-banner" },
    });
  });

  it("keeps the attribution of the report that set a view's INP and CLS, and of the latest LCP", async () => {
    start();
    await h.advance(1000);
    vitals.callbacks.INP(inp(300, { interactionTarget: "button.slow" }));
    vitals.callbacks.INP(inp(120, { interactionTarget: "button.fast" }));
    vitals.callbacks.CLS(cls(0.2, "div.first"));
    vitals.callbacks.CLS(cls(0.05, "div.later"));
    vitals.callbacks.LCP(lcp({ target: "h1" }));
    vitals.callbacks.LCP(lcp({ target: "img.hero" }));
    h.hide();

    const [view] = h.views();

    expect(view.vit).toMatchObject({ inp: 300, cls: 0.2 });

    expect([view.va!.inp!.el, view.va!.cls!.el, view.va!.lcp!.el]).toEqual([
      "button.slow",
      "div.first",
      "img.hero",
    ]);
  });

  it("files INP and CLS attribution under the view they happened in", async () => {
    start();
    await h.advance(1000);
    history.pushState(null, "", "/second");
    await h.advance(500);
    vitals.callbacks.INP(inp(200, { interactionTarget: "a.nav-link" }, 400));
    vitals.callbacks.INP(inp(500, { interactionTarget: "button.add" }, 1200));
    h.hide();

    const [load, second] = h.views();

    expect([load.va?.inp?.el, second.va?.inp?.el]).toEqual([
      "a.nav-link",
      "button.add",
    ]);
  });

  it("sends the values without attribution when it is off", async () => {
    start({ attribution: false });
    vitals.callbacks.LCP(lcp());
    vitals.callbacks.INP(inp(872));
    h.hide();
    expect(h.views()[0].vit).toEqual({ lcp: 2310, inp: 872 });
    expect(h.views()[0]).not.toHaveProperty("va");
  });

  it("lets beforeSend see and scrub it", () => {
    start({
      beforeSend: (event) =>
        event.type === "view"
          ? {
              type: "view",
              view: {
                ...event.view,
                attribution: { ...event.view.attribution, lcp: undefined },
              },
            }
          : event,
    });

    vitals.callbacks.LCP(lcp());
    vitals.callbacks.CLS(cls(0.12, "div.promo-banner"));
    h.hide();
    expect(h.views()[0].va).toEqual({ cls: { el: "div.promo-banner" } });
  });

  it("keeps a passive no-op pointerdown listener while on, so Chrome names a click's INP element", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");

    start();

    const added = add.mock.calls.filter(([type]) => type === "pointerdown");

    expect(added).toEqual([
      ["pointerdown", expect.any(Function), { capture: true, passive: true }],
    ]);

    const listener = added[0][1] as () => unknown;

    expect(listener()).toBeUndefined();
    stop();

    expect(remove).toHaveBeenCalledWith("pointerdown", listener, {
      capture: true,
      passive: true,
    });

    add.mockClear();
    h = createHarness();
    start({ attribution: false });

    expect(add.mock.calls.filter(([type]) => type === "pointerdown")).toEqual(
      [],
    );
  });

  it("never lets a malformed report break the page", () => {
    start();

    expect(() =>
      vitals.callbacks.INP({
        name: "INP",
        value: 50,
        entries: [{ startTime: 1 }],
        attribution: { longestScript: { entry: null } },
      }),
    ).not.toThrow();

    h.hide();
    expect(client.currentTraceId()).toBeDefined();
  });
});
