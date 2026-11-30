import { client } from "../core/client";
import { createHarness, start, stop, type Harness } from "../../test/harness";
import type { ObserveIntegration } from "../core/types";
import { clickSpans, errorData, failedRequests, longFrames } from "./index";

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
  document.body.innerHTML = "";
});

/** Page requests answer with the status the URL's `?status=` asks for; `?fail` rejects as a network error. */
function answerByUrl(): void {
  const ingest = globalThis.fetch;

  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.href);

      if (url.pathname.startsWith("/browser/v1/")) return ingest(input, init);
      if (url.searchParams.has("fail")) throw new TypeError("Failed to fetch");

      return new Response("{}", {
        status: Number(url.searchParams.get("status") || 200),
      });
    },
  ) as typeof fetch;
}

describe("failedRequests", () => {
  it("makes a handled HTTPError of a 5xx, named by method, folded path and status, tagged and with no stack", async () => {
    answerByUrl();
    start({ integrations: [failedRequests()] });
    await fetch("/api/orders/8812?status=503&token=t");
    await fetch("/api/orders/8812?status=404");
    await fetch("/api/orders/1?fail").catch(() => {});
    h.hide();

    expect(h.errors()).toEqual([
      {
        vid: client.currentTraceId(),
        cls: "HTTPError",
        msg: "GET /api/orders/:id → 503",
        h: true,
        at: expect.any(String),
        rt: "/",
        tg: { status: "503", method: "GET", host: location.host },
        url: "/",
        bc: [{ k: "fetch", o: 0, m: "GET /api/orders/8812", sc: 503, d: 0 }],
      },
    ]);

    // A handled error: no crash.
    expect(h.crashes()).toEqual([]);
  });

  it("takes statuses and ranges, a request with no response with network, and targets", async () => {
    answerByUrl();

    start({
      integrations: [
        failedRequests({
          statuses: [404, [500, 502]],
          network: true,
          targets: ["/api/", /\/v2\//],
        }),
      ],
    });

    for (const url of [
      "/api/a?status=404",
      "/api/b?status=503",
      "/api/c?status=502",
      "/api/d?fail",
      "/other?status=500",
      "/v2/e?status=500",
    ]) {
      await fetch(url).catch(() => {});
    }

    h.hide();

    expect(h.errors().map((e) => e.msg)).toEqual([
      "GET /api/a → 404",
      "GET /api/c → 502",
      "GET /api/d → no response",
      "GET /v2/e → 500",
    ]);

    expect(h.errors()[2].tg!.status).toBe("0");
  });

  it("files the error under the view the request started in, even when it ends in the next", async () => {
    let answer!: (r: Response) => void;
    const ingest = globalThis.fetch;

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/browser/v1/")
        ? ingest(input, init)
        : new Promise<Response>((r) => (answer = r)),
    ) as typeof fetch;

    start({ integrations: [failedRequests()] });

    const first = client.currentTraceId();
    const pending = fetch("/api/slow");

    history.pushState(null, "", "/next");
    answer(new Response("", { status: 500 }));
    await pending;
    h.hide();

    expect(h.errors().map((e) => [e.msg, e.vid])).toEqual([
      ["GET /api/slow → 500", first],
    ]);
  });
});

describe("clickSpans", () => {
  it("makes a span of a click that started requests, to the end of the last one", async () => {
    const pending: ((r: Response) => void)[] = [];
    const ingest = globalThis.fetch;

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/browser/v1/")
        ? ingest(input, init)
        : new Promise<Response>((r) => pending.push(r)),
    ) as typeof fetch;

    start({ integrations: [clickSpans()] });
    document.body.innerHTML = `<form id="checkout"><button class="btn pay">Pay</button></form>`;

    const button = document.querySelector("button")!;
    let requests: Promise<Response>[] = [];

    button.addEventListener("click", () => {
      requests = [fetch("/api/cart"), fetch("/api/pay")];
    });

    await h.advance(100);
    button.click();
    await h.advance(40);
    pending[0](new Response("{}"));
    await h.advance(80);
    pending[1](new Response("{}"));
    await Promise.all(requests);

    // A fast click that started nothing is no span.
    document.body.click();
    button.dispatchEvent(new MouseEvent("click"));
    await h.advance(10);
    h.hide();

    const t = h.views()[0].t!;
    const clicks = t.filter((s) => s.k == "click");

    expect(clicks).toEqual([
      {
        n: "form#checkout>button.btn.pay",
        s: expect.stringMatching(/^[0-9a-f]{16}$/),
        so: 100,
        d: 120,
        k: "click",
        p: 0,
      },
    ]);

    expect(t.filter((s) => !s.k).map((s) => s.ui)).toEqual([
      "form#checkout>button.btn.pay",
      "form#checkout>button.btn.pay",
    ]);
  });

  it("makes a span of a click that took 50 ms or more to handle, and keeps 20 a view", async () => {
    start({ integrations: [clickSpans()], ignoreSpans: ["#skip"] });
    document.body.innerHTML = `<div><button id="slow">Slow</button><button id="skip">Skip</button></div>`;

    const slow = document.getElementById("slow")!;

    slow.addEventListener("click", () => vi.setSystemTime(Date.now() + 60));

    document
      .getElementById("skip")!
      .addEventListener("click", () => vi.setSystemTime(Date.now() + 60));

    for (let i = 0; i < 25; i++) {
      slow.click();
      await h.advance(1);
    }

    document.getElementById("skip")!.click();
    await h.advance(1);
    h.hide();

    const clicks = h.views()[0].t!.filter((s) => s.k == "click");

    expect(clicks).toHaveLength(20);
    expect(clicks[0]).toMatchObject({ n: "button#slow", d: 60 });
  });

  it("makes one span of Enter on a button: the key press and the click it makes", async () => {
    const ingest = globalThis.fetch;

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/browser/v1/")
        ? ingest(input, init)
        : Promise.resolve(new Response("{}")),
    ) as typeof fetch;

    start({ integrations: [clickSpans()] });
    document.body.innerHTML = `<div><button id="pay">Pay</button><input id="q" /></div>`;

    const pay = document.getElementById("pay")!;

    pay.addEventListener("click", () => {
      vi.setSystemTime(Date.now() + 60);
      void fetch("/api/pay");
    });

    // As a browser does it: keydown, then the click it makes, in one task.
    pay.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    pay.click();
    await h.advance(1);

    // Typing elsewhere, then a click on another element in the same task, is two.
    document
      .getElementById("q")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));

    vi.setSystemTime(Date.now() + 60);
    pay.click();
    await h.advance(1);
    h.hide();

    const clicks = h.views()[0].t!.filter((s) => s.k == "click");

    // Each made when it first qualified: by the request's end, or the next task.
    expect(clicks.map((s) => s.n).sort()).toEqual([
      "button#pay",
      "button#pay",
      "input#q",
    ]);
  });

  it("makes none with click breadcrumbs off", async () => {
    start({ integrations: [clickSpans()], breadcrumbs: { clicks: false } });
    document.body.innerHTML = `<div><button id="slow">Slow</button></div>`;

    document
      .getElementById("slow")!
      .addEventListener("click", () => vi.setSystemTime(Date.now() + 60));

    document.getElementById("slow")!.click();
    await h.advance(1);
    h.hide();
    expect(h.views()[0].t).toBeUndefined();
  });
});

describe("longFrames", () => {
  let observed: ((list: { getEntries(): unknown[] }) => void) | undefined;
  let types: string[] = [];

  beforeEach(() => {
    observed = undefined;
    types = ["long-animation-frame"];

    const Fake = class {
      static get supportedEntryTypes() {
        return types;
      }
      constructor(private cb: (list: { getEntries(): unknown[] }) => void) {}
      observe(opts: { type: string }) {
        if (opts.type == "long-animation-frame") observed = this.cb;
      }
      disconnect() {}
    };

    vi.stubGlobal("PerformanceObserver", Fake);
  });

  afterEach(() => vi.unstubAllGlobals());

  const frame = (
    startTime: number,
    duration: number,
    scripts: unknown[] = [],
  ) => ({ startTime, duration, scripts });

  it("makes a span of each frame over the threshold, named by its longest script, 10 a view", async () => {
    start({
      integrations: [longFrames({ minDurationMs: 120 })],
      assets: false,
    });

    await h.advance(500);

    observed!({
      getEntries: () => [
        frame(10, 150, [
          {
            duration: 30,
            sourceURL: "https://cdn.test/a.js?v=1",
            sourceFunctionName: "small",
          },
          {
            duration: 110,
            sourceURL: `${location.origin}/assets/app.js?token=t`,
            sourceFunctionName: "onSubmit",
          },
        ]),
        frame(200, 119),
        frame(300, 130),
        frame(400, 130, [
          { duration: 100, sourceURL: "", sourceFunctionName: "" },
        ]),
        ...Array.from({ length: 12 }, (_, i) => frame(410 + i, 125)),
      ],
    });

    h.hide();

    const frames = h.views()[0].t!.filter((s) => s.k == "lf");

    expect(frames).toHaveLength(10);

    expect(frames.slice(0, 3)).toEqual([
      {
        n: "/assets/app.js onSubmit",
        s: expect.any(String),
        so: 10,
        d: 150,
        k: "lf",
        p: 0,
      },
      {
        n: "long frame",
        s: expect.any(String),
        so: 300,
        d: 130,
        k: "lf",
        p: 0,
      },
      {
        n: "long frame",
        s: expect.any(String),
        so: 400,
        d: 130,
        k: "lf",
        p: 0,
      },
    ]);
  });

  it("does nothing where the browser has no Long Animation Frames", () => {
    types = [];
    start({ integrations: [longFrames()] });
    expect(observed).toBeUndefined();
  });
});

describe("errorData", () => {
  it("sends up to 10 of an error's own primitive fields, masked and cut, which beforeSend sees", () => {
    const seen: unknown[] = [];

    start({
      integrations: [errorData()],
      beforeSend: (event) => (
        event.type == "error" && seen.push(event.error.extra), event
      ),
    });

    const error = Object.assign(new Error("request failed"), {
      code: "E_ORDER",
      status: 404,
      retryable: false,
      config: { url: "/x" },
      nan: NaN,
      url: "https://api.test/orders?token=t",
      long: "x".repeat(300),
      ["k".repeat(80)]: 1,
    });

    client.captureError(error);

    const many = Object.assign(
      new Error("many"),
      Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`f${i}`, i])),
    );

    client.captureError(many);
    client.captureError("a string has no fields");
    h.hide();

    const [first, second, third] = h.errors();

    expect(first.ex).toEqual({
      code: "E_ORDER",
      status: 404,
      retryable: false,
      url: "https://api.test/orders?token=%5BREDACTED%5D",
      long: "x".repeat(128),
      ["k".repeat(64)]: 1,
    });

    expect(Object.keys(second.ex!)).toHaveLength(10);
    expect(third).not.toHaveProperty("ex");
    expect(seen[0]).toEqual(first.ex);
  });
});

describe("the hub", () => {
  it("keeps the core working when an add-on throws, in setup or in a handler", async () => {
    const broken: ObserveIntegration[] = [
      {
        name: "broken setup",
        setup: () => {
          throw new Error("setup");
        },
      },
      {
        name: "broken handlers",
        setup(hub) {
          hub.on("request", () => {
            throw new Error("request");
          });

          hub.on("error", () => {
            throw new Error("error");
          });
        },
      },
    ];

    start({ integrations: broken });
    await fetch("/api/x");
    client.captureError(new Error("still captured"));
    h.hide();
    expect(h.errors().map((e) => e.msg)).toEqual(["still captured"]);
    expect(h.views()[0].t!.map((s) => s.n)).toEqual(["GET /api/x"]);
  });

  it("adds no span to a view already sent, nor one ignoreSpans names", async () => {
    let hub!: Parameters<ObserveIntegration["setup"]>[0];

    start({
      integrations: [{ name: "probe", setup: (x) => void (hub = x) }],
      ignoreSpans: [/^ignored/],
    });

    await h.advance(10);
    expect(hub.span(5, "ignored frame", 100, "lf", 10)).toBeUndefined();

    expect(hub.span(5, "kept", 100, "lf", 10)).toMatchObject({
      n: "kept",
      so: 5,
      d: 100,
    });

    history.pushState(null, "", "/next");
    await h.advance(6000);
    expect(hub.span(5, "late", 100, "lf", 10)).toBeUndefined();
    expect(h.views()[0].t!.map((s) => s.n)).toEqual(["kept"]);
  });
});
