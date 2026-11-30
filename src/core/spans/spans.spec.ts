import { client } from "../client";
import {
  createHarness,
  json,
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

describe("custom spans", () => {
  const SPAN_ID = /^[0-9a-f]{16}$/;

  it("times observe.span(), hands it the span, and keeps what the callback returns or throws", async () => {
    start();
    await h.advance(10);

    let inner: string | undefined;

    expect(client.span("compute", (span) => ((inner = span.id), 42))).toBe(42);

    const error = new TypeError("nope");

    expect(() =>
      client.span("fails", () => {
        throw error;
      }),
    ).toThrow(error);

    const promised = client.span("load", async () => {
      await h.advance(30);
      return "done";
    });

    await expect(promised).resolves.toBe("done");

    const rejected = client.span("reject", () =>
      Promise.reject(new RangeError("late")),
    );

    await expect(rejected).rejects.toThrow("late");

    await expect(
      client
        .span("thrown string", () => Promise.reject("plain"))
        .catch(() => "caught"),
    ).resolves.toBe("caught");

    h.hide();

    const view = h.views()[0];

    // Custom spans travel in the beacon's own spans, not in the view.
    expect(view.t).toBeUndefined();

    expect(h.spans().map((s) => [s.n, s.f, s.fc])).toEqual([
      ["compute", undefined, undefined],
      ["fails", 1, "TypeError"],
      ["load", undefined, undefined],
      ["reject", 1, "RangeError"],
      ["thrown string", 1, undefined],
    ]);

    expect(h.spans()[0]).toEqual({
      vid: view.id,
      s: inner,
      n: "compute",
      at: expect.any(String),
      rt: "/",
      so: 10,
      d: 0,
    });

    expect(h.spans()[2].d).toBe(30);
    expect(inner).toMatch(SPAN_ID);
  });

  it("takes an op, tags and a parent, and startSpan runs until end()", async () => {
    start();

    const parent = client.startSpan("checkout", {
      op: "flow",
      tags: { "cart.size": 3 },
    });

    await h.advance(5);

    const child = client.startSpan("render", { parent, op: "ui.render" });

    child.setTag("coupon", "SPRING").addTags({ express: true, total: 42.5 });
    await h.advance(20);
    child.end();
    child.end();
    parent.setTag("cart.size", 4).fail();
    await h.advance(5);
    parent.end();

    // Never ended: never sent.
    client.startSpan("abandoned");
    h.hide();

    expect(h.spans()).toEqual([
      {
        vid: client.currentTraceId(),
        s: child.id,
        pa: parent.id,
        n: "render",
        op: "ui.render",
        at: expect.any(String),
        rt: "/",
        so: 5,
        d: 20,
        tg: { coupon: "SPRING", express: true, total: 42.5 },
      },
      {
        vid: client.currentTraceId(),
        s: parent.id,
        n: "checkout",
        op: "flow",
        at: expect.any(String),
        rt: "/",
        so: 0,
        d: 30,
        f: 1,
        tg: { "cart.size": 4 },
      },
    ]);

    expect(Date.parse(h.spans()[0].at) - Date.parse(h.spans()[1].at)).toBe(5);
  });

  it("caps tags at 10, keys at 64 and strings at 128, and keeps only strings, finite numbers and booleans", () => {
    start();

    const span = client.startSpan("tags");

    for (let i = 0; i < 12; i++) span.setTag(`t${i}`, i);
    span.setTag("t0", "x".repeat(200)).setTag("k".repeat(80), 1);

    span.addTags({
      nan: NaN,
      inf: Infinity,
      obj: {} as any,
      nil: null as any,
      "": 1,
    });

    span.end();
    h.hide();

    const tg = h.spans()[0].tg!;

    expect(Object.keys(tg)).toEqual(
      Array.from({ length: 10 }, (_, i) => `t${i}`),
    );

    expect(tg.t0).toBe("x".repeat(128));
    expect(tg.t9).toBe(9);
  });

  it("cuts names at 200 and an op at 64, and drops a span or offset over an hour", async () => {
    start();
    client.startSpan("n".repeat(300), { op: "o".repeat(100) }).end();

    const long = client.startSpan("longer than an hour");

    await h.advance(3_600_000);
    long.end();
    client.startSpan("starts an hour into its view").end();
    h.hide();

    expect(h.spans().map((s) => [s.n.length, s.op?.length])).toEqual([
      [200, 64],
    ]);
  });

  it("sends a span that outlives its view, in a later beacon, with that view's id and route", async () => {
    start();
    history.pushState(null, "", "/checkout/1");

    const checkout = client.currentTraceId();
    const span = client.startSpan("payment");

    history.pushState(null, "", "/done");

    // The checkout view closes and goes out on the next flush.
    await h.advance(6000);
    expect(h.views().map((v) => v.rt)).toEqual(["/", "/checkout/:id"]);
    expect(h.spans()).toEqual([]);
    span.end();
    await h.advance(5000);

    expect(h.spans()).toEqual([
      expect.objectContaining({
        n: "payment",
        vid: checkout,
        rt: "/checkout/:id",
      }),
    ]);

    expect(h.posts.at(-1)!.body.views).toEqual([]);
  });

  it("keeps 100 a view and 1,000 a page, and packs 50 a beacon", async () => {
    start();
    for (let i = 0; i < 120; i++) client.startSpan(`load ${i}`).end();

    for (let v = 0; v < 12; v++) {
      history.pushState(null, "", `/page-${v}`);
      for (let i = 0; i < 100; i++) client.startSpan(`s${i}`).end();
    }

    h.hide();

    const sent = [...h.posts, ...h.beacons.map((body) => ({ body }))]
      .map((p) => p.body.spans.length)
      .filter(Boolean);

    expect(sent.every((n) => n <= 50)).toBe(true);
    expect(h.spans()).toHaveLength(1000);
    expect(h.spans().filter((s) => s.rt == "/")).toHaveLength(100);
  });

  it("drops what ignoreSpans names, fetch spans too, and what beforeSendSpan drops or throws on", async () => {
    start({
      ignoreSpans: ["poll", /^GET \/api\/health/],
      beforeSendSpan(span) {
        if (span.name == "drop") return null;
        if (span.name == "throw") throw new Error("a bug in the hook");

        return { ...span, tags: { ...span.tags, scrubbed: true } };
      },
    });

    for (const name of ["poll inbox", "drop", "throw", "kept"])
      client.startSpan(name).end();

    await fetch("/api/health");
    await fetch("/api/orders/1");
    await h.advance(10);
    h.hide();

    expect(h.spans().map((s) => [s.n, s.tg])).toEqual([
      ["kept", { scrubbed: true }],
    ]);

    expect(h.views()[0].t!.map((s) => s.n)).toEqual(["GET /api/orders/:id"]);
  });

  it("holds spans while consent is pending, and never queues one a drop came after it started", () => {
    start({ consent: "pending" });
    client.startSpan("held").end();

    const across = client.startSpan("across the refusal");

    client.consent(false);
    client.consent(true);
    across.end();
    client.startSpan("after").end();
    h.hide();
    expect(h.spans().map((s) => s.n)).toEqual(["after"]);
  });

  it("sends nothing for an unsampled session, a view viewSampleRate left out, or before init", () => {
    const early = client.startSpan("before init");

    expect(early.id).toMatch(SPAN_ID);
    early.setTag("a", 1).fail(new Error("x")).end();
    start({ viewSampleRate: (view) => (view.route == "/admin" ? 0 : 1) });
    history.pushState(null, "", "/admin");
    client.startSpan("on a view left out").end();
    history.pushState(null, "", "/home");
    client.startSpan("kept").end();
    h.hide();
    expect(h.spans().map((s) => s.n)).toEqual(["kept"]);
  });

  it("retries a span after a 5xx, but not after a network error, as a view: each copy is stored", async () => {
    start();

    let status = 500;

    h.reply = () => {
      if (status == 0) throw new TypeError("Failed to fetch");
      return json({ ok: true }, status);
    };

    client.startSpan("after a 5xx").end();
    await client.flush();
    status = 202;

    // Not at once: a 5xx is waited out, 10 s the first time.
    await client.flush();
    expect(h.posts).toHaveLength(1);
    await h.advance(10_000);
    status = 0;
    client.startSpan("after a network error").end();
    await client.flush();
    status = 202;
    await h.advance(30_000);

    expect(h.posts.map((p) => p.body.spans.map((s) => s.n))).toEqual([
      ["after a 5xx"],
      ["after a 5xx"],
      ["after a network error"],
    ]);
  });
});
