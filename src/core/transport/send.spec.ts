import { client, SDK_VERSION, STORAGE_KEY } from "../client";
import {
  createHarness,
  INGEST_URL,
  json,
  mintedAt,
  start,
  stop,
  UUIDV7,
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

describe("transport", () => {
  it("sends a closed view on the next flush, by fetch, as text/plain without credentials", async () => {
    start({ release: "2f1c9e7", environment: "production" });
    await h.advance(100);
    history.pushState(null, "", "/orders/8812");
    await h.advance(6000);

    expect(h.posts).toHaveLength(1);

    const [post] = h.posts;

    expect(post.url).toBe(INGEST_URL);

    expect(post.init).toMatchObject({
      method: "POST",
      keepalive: true,
      credentials: "omit",
      headers: { "content-type": "text/plain;charset=UTF-8" },
    });

    expect(new Headers(post.init.headers).get("traceparent")).toBeNull();

    expect(post.body).toMatchObject({
      v: 1,
      sdk: SDK_VERSION,
      rel: "2f1c9e7",
      env: "production",
      sr: 1,
      errors: [],
      // Always sent, possibly empty.
      spans: [],
      crashes: [],
    });

    expect(post.body.sid).toMatch(/^s_[0-9A-Za-z]{16}$/);

    expect(post.body.ua).toEqual({
      b: expect.any(String),
      bv: expect.any(String),
      os: expect.any(String),
      dc: expect.stringMatching(/^(desktop|mobile|tablet)$/),
    });

    expect(post.raw).not.toContain(navigator.userAgent);

    expect(post.body.views).toEqual([
      expect.objectContaining({ rt: "/", url: "/", nav: "load" }),
    ]);
  });

  it("sends each view once: the open one on hide, and what the page does next in a view of its own", async () => {
    start();
    await h.advance(100);
    history.pushState(null, "", "/orders/8812");
    h.hide();
    expect(h.beacons).toHaveLength(1);

    expect(h.beacons[0].views.map((v) => [v.nav, v.rt])).toEqual([
      ["load", "/"],
      ["push", "/orders/:id"],
    ]);

    // Nothing happens on the page: nothing more is sent, however often it is hidden.
    h.hide();
    window.dispatchEvent(new Event("pagehide"));
    await h.advance(10_000);
    expect(h.views()).toHaveLength(2);

    // The user is back and the page works on: the view that was sent is
    // over, so the request is recorded in a `back` view of the same route.
    client.setRoute("/orders/:orderId");
    await fetch("/api/after-hide");
    h.hide();

    expect(h.views().map((v) => [v.nav, v.rt])).toEqual([
      ["load", "/"],
      ["push", "/orders/:id"],
      ["back", "/orders/:orderId"],
    ]);

    expect(h.views()[1].t).toBeUndefined();
    expect(h.views()[2].t!.map((s) => s.n)).toEqual(["GET /api/after-hide"]);

    // One view for the return, however much happens in it.
    await fetch("/api/after-hide");
    expect(h.views()).toHaveLength(3);

    history.pushState(null, "", "/next");
    h.hide();

    expect(h.views().map((v) => v.rt)).toEqual([
      "/",
      "/orders/:id",
      "/orders/:orderId",
      "/orders/:orderId",
      "/next",
    ]);

    expect(new Set(h.views().map((v) => v.id)).size).toBe(5);
  });

  it("starts the view of a return when the page was shown again, so a slow click's INP lands in it", async () => {
    start();
    h.hide();
    expect(h.views()).toHaveLength(1);
    await h.advance(60_000);
    document.dispatchEvent(new Event("visibilitychange"));
    await h.advance(2_000);
    client.captureError(new Error("after the return"));
    h.hide();

    const [first, second] = h.views();

    expect(second.nav).toBe("back");

    // From when it was shown, not from when something first happened in it.
    expect(Date.parse(second.at) - Date.parse(first.at)).toBe(60_000);
    expect(h.errors()[0].vid).toBe(second.id);
  });

  it("starts no view for a return to a page whose view was dropped, left out or never sent", async () => {
    start({ viewSampleRate: 0 });
    h.hide();
    await fetch("/api/after-hide");
    h.hide();
    expect(h.views()).toEqual([]);
    stop();
    h = createHarness();

    start({ consent: "pending" });
    h.hide();
    await fetch("/api/after-hide");
    client.consent(true);
    h.hide();

    // Held, not sent, so still the one view - with the request in it.
    expect(h.views().map((v) => [v.nav, v.t?.length])).toEqual([["load", 1]]);
  });

  it("keeps a view whose beacon was refused, and sends it later", async () => {
    start();
    h.beaconAccepts = false;
    h.hide();
    expect(h.beacons).toHaveLength(0);
    h.beaconAccepts = true;
    h.hide();
    expect(h.views()).toHaveLength(1);
  });

  it("on hide, serialises no further than the browser takes, and keeps the rest", async () => {
    start();

    for (let i = 1; i <= 45; i++) {
      await h.advance(10);
      history.pushState(null, "", `/page-${i}`);
    }

    h.beaconAccepts = false;

    const stringify = vi.spyOn(JSON, "stringify");

    try {
      h.hide();

      // One beacon's worth (20 views and the one that starts the next), not 46.
      expect(stringify.mock.calls.length).toBeLessThan(30);
    } finally {
      stringify.mockRestore();
    }

    h.beaconAccepts = true;
    h.hide();
    expect(h.beacons.map((b) => b.views.length)).toEqual([20, 20, 6]);
  });

  it("packs a flush one beacon at a time, each once the last one's reply is in", async () => {
    start();

    for (let i = 1; i <= 99; i++) {
      await h.advance(10);
      history.pushState(null, "", `/page-${i}`);
    }

    await h.advance(1500);

    let release!: (r: Response) => void;

    h.reply = (() =>
      new Promise<Response>(
        (resolve) => (release = resolve),
      )) as unknown as () => Response;

    const stringify = vi.spyOn(JSON, "stringify");
    let flushing: Promise<void>;

    try {
      flushing = client.flush();

      // The first beacon is out, and only it was serialised: 20 views and
      // the one that starts the next, not 99 views in five beacons.
      expect(h.posts).toHaveLength(1);
      expect(stringify.mock.calls.length).toBeLessThan(30);
    } finally {
      stringify.mockRestore();
    }

    h.reply = () => json({ ok: true });
    release(json({ ok: true }));
    await flushing;

    expect(h.posts.map((p) => p.body.views.length)).toEqual([
      20, 20, 20, 20, 19,
    ]);
  });

  it("does not send again what a hide-time flush sent while a reply was awaited", async () => {
    start();

    for (let i = 1; i <= 45; i++) {
      await h.advance(10);
      history.pushState(null, "", `/page-${i}`);
    }

    await h.advance(1500);

    let release!: (r: Response) => void;

    h.reply = (() =>
      new Promise<Response>(
        (resolve) => (release = resolve),
      )) as unknown as () => Response;

    const flushing = client.flush();

    expect(h.posts).toHaveLength(1);

    // The tab is switched away while the first reply is out.
    h.hide();
    h.reply = () => json({ ok: true });
    release(json({ ok: true }));
    await flushing;

    const ids = h.views().map((v) => v.id);

    expect(ids).toHaveLength(46);
    expect(new Set(ids).size).toBe(46);
  });

  it("on hide, sends errors before views when not everything fits", async () => {
    start();

    for (let i = 1; i <= 30; i++) {
      await h.advance(10);
      history.pushState(null, "", `/page-${i}`);
    }

    for (let i = 0; i < 25; i++) client.captureError(new Error(`held ${i}`));

    // The browser takes one beacon of what the page holds, as when it is
    // left with more than 64 KiB queued.
    const beacon = vi.mocked(navigator.sendBeacon);
    const accept = beacon.getMockImplementation()!;
    let sent = 0;

    beacon.mockImplementation((url, body) =>
      sent++ ? false : accept(url, body),
    );

    h.hide();
    expect(h.beacons).toHaveLength(1);

    expect(h.beacons[0].errors.map((e) => e.msg)).toEqual(
      Array.from({ length: 20 }, (_, i) => `held ${i}`),
    );

    expect(h.beacons[0].views).toEqual([]);
  });

  it("splits into beacons of at most 20 views", async () => {
    start();

    for (let i = 1; i <= 45; i++) {
      await h.advance(10);
      history.pushState(null, "", `/page-${i}`);
    }

    await client.flush();
    expect(h.posts.map((p) => p.body.views.length)).toEqual([20, 20, 5]);

    for (const p of h.posts)
      expect(new TextEncoder().encode(p.raw).length).toBeLessThanOrEqual(65536);
  });

  it("splits errors by bytes, counting UTF-8", async () => {
    start();

    for (let i = 0; i < 20; i++) {
      const err = new Error(`zażółć ${i}`);

      err.stack =
        `Error: zażółć ${i}\n` +
        "    at ż (https://app.test/ż.js:1:1)\n".repeat(400);

      client.captureError(err);
    }

    await client.flush();
    expect(h.posts.length).toBeGreaterThan(1);

    for (const p of h.posts)
      expect(new TextEncoder().encode(p.raw).length).toBeLessThanOrEqual(65536);

    expect(h.errors()).toHaveLength(20);
  });

  it("stops for pauseSeconds, keeps queueing, and sends after", async () => {
    start();

    h.reply = () =>
      json({
        ok: true,
        serverTime: new Date().toISOString(),
        pauseSeconds: 300,
      });

    client.captureError(new Error("first"));
    await client.flush();
    expect(h.posts).toHaveLength(1);

    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY)!).pu).toBeGreaterThan(
      Date.now(),
    );

    h.reply = () => json({ ok: true, serverTime: new Date().toISOString() });
    client.captureError(new Error("second"));
    await h.advance(60_000);
    h.hide();
    expect(h.posts).toHaveLength(1);
    expect(h.beacons).toHaveLength(0);
    await h.advance(245_000);
    expect(h.errors().map((e) => e.msg)).toEqual(["first", "second"]);
  });

  it("pauses on 429 for Retry-After", async () => {
    start();

    h.reply = () =>
      new Response("", { status: 429, headers: { "retry-after": "60" } });

    client.captureError(new Error("one"));
    await client.flush();
    h.reply = () => json({ ok: true });
    client.captureError(new Error("two"));
    await h.advance(55_000);
    expect(h.posts).toHaveLength(1);
    await h.advance(10_000);
    expect(h.posts).toHaveLength(2);
    expect(h.posts[1].body.errors.map((e) => e.msg)).toEqual(["two"]);
  });

  it("takes a lower sampleRate from a reply, never a higher one, and keeps it for the session", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.3);
    start({ sampleRate: 0.8 });
    h.reply = () => json({ ok: true, sampleRate: 0.5 });
    client.captureError(new Error("a"));
    await client.flush();
    h.reply = () => json({ ok: true, sampleRate: 0.9 });
    client.captureError(new Error("b"));
    await client.flush();
    expect(h.posts.map((p) => p.body.sr)).toEqual([0.8, 0.5]);

    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      r: 0.3,
      sr: 0.5,
    });

    // The session's draw (0.3) is now above the rate: it stops sending.
    h.reply = () => json({ ok: true, sampleRate: 0.2 });
    client.captureError(new Error("c"));
    await client.flush();
    client.captureError(new Error("d"));
    history.pushState(null, "", "/x");
    await client.flush();
    h.hide();
    expect(h.posts).toHaveLength(3);
    expect(h.beacons).toHaveLength(0);
  });

  it("derives the clock offset from serverTime and mints later ids on the corrected clock", async () => {
    start();

    h.reply = () =>
      json({
        ok: true,
        serverTime: new Date(Date.now() + 120_000).toISOString(),
      });

    client.captureError(new Error("tick"));
    await client.flush();
    await h.advance(500);
    history.pushState(null, "", "/later");

    const id = client.currentTraceId()!;

    expect(id).toMatch(UUIDV7);

    const expected = Date.now() + 120_000;

    expect(Math.abs(mintedAt(id) - expected)).toBeLessThan(5);
    client.captureError(new Error("after"));
    h.hide();

    const view = h.views().find((v) => v.id === id)!;

    expect(Math.abs(Date.parse(view.at) - expected)).toBeLessThan(5);

    const error = h.errors().find((e) => e.msg === "after")!;

    expect(
      Math.abs(Date.parse(error.at) - (Date.now() + 120_000)),
    ).toBeLessThan(5);

    expect(
      JSON.parse(sessionStorage.getItem(STORAGE_KEY)!).off,
    ).toBeGreaterThan(119_000);
  });

  it("stops sending after a 401 or 403", async () => {
    start();
    h.reply = () => json({ ok: false }, 403);
    client.captureError(new Error("one"));
    await client.flush();
    client.captureError(new Error("two"));
    await h.advance(30_000);
    h.hide();
    expect(h.posts).toHaveLength(1);
    expect(h.beacons).toHaveLength(0);
  });

  it("after a 401 or 403 lets go of what it holds, and records and propagates nothing more", async () => {
    start();

    h.reply = () =>
      json({ ok: false, message: "Origin not allowed for this key" }, 403);

    history.pushState(null, "", "/orders");
    await h.advance(1500);
    await client.flush();
    expect(h.posts).toHaveLength(1);
    await fetch("/api/orders/7");
    client.captureError(new Error("after"));
    expect(h.calls.at(-1)!.headers.get("traceparent")).toBeNull();
    expect(client.currentTraceId()).toMatch(UUIDV7);
    h.reply = () => json({ ok: true });
    await h.advance(30_000);
    h.hide();
    expect(h.posts).toHaveLength(1);
    expect(h.beacons).toHaveLength(0);
  });

  it("retries a beacon that got a 5xx, three times at most, waiting longer each time", async () => {
    start();
    h.reply = () => new Response("", { status: 503 });
    history.pushState(null, "", "/b");
    client.captureError(new Error("flaky"));

    // The first try at 5 s; the server is in trouble, so 10 s before the next.
    await h.advance(14_000);
    expect(h.posts).toHaveLength(1);
    await h.advance(1_000);
    expect(h.posts).toHaveLength(2);

    // Then 20 s, and after the third it is given up.
    await h.advance(19_000);
    expect(h.posts).toHaveLength(2);
    await h.advance(120_000);
    expect(h.posts).toHaveLength(3);

    expect(
      h.posts.every(
        (p) => p.body.errors[0]?.msg === "flaky" && p.body.views.length === 1,
      ),
    ).toBe(true);
  });

  it("after a network error, retries errors but not views, which may have been stored", async () => {
    start();

    let fail = true;

    h.reply = () => {
      if (fail) throw new TypeError("Failed to fetch");
      return json({ ok: true });
    };

    history.pushState(null, "", "/b");
    client.captureError(new Error("kept"));
    await client.flush();
    fail = false;

    // Backs off before trying again.
    await h.advance(9_000);
    expect(h.posts).toHaveLength(1);
    await h.advance(6_000);
    expect(h.posts).toHaveLength(2);
    expect(h.posts[1].body.views).toEqual([]);
    expect(h.posts[1].body.errors.map((e) => e.msg)).toEqual(["kept"]);
  });

  it("sends a flush's first beacon keepalive and the rest of its burst without", async () => {
    start();

    // Firefox turns down a keepalive request while the last one's share of the budget is still held.
    let held = false;

    h.reply = () => {
      const { keepalive } = h.posts[h.posts.length - 1].init;

      if (keepalive && held)
        throw new TypeError("NetworkError when attempting to fetch resource.");

      held ||= !!keepalive;

      return json({ ok: true, serverTime: new Date().toISOString() });
    };

    history.pushState(null, "", "/b");

    const burst = Array.from({ length: 9 }, (_, i) => `burst ${i}`);

    for (const msg of burst) {
      const error = new Error(msg);

      error.stack = `Error: ${msg}\n${"x".repeat(16_000)}`;
      client.captureError(error);
    }

    await client.flush();

    // Three beacons, each once, none lost.
    expect(h.posts.map((p) => p.init.keepalive)).toEqual([true, false, false]);

    expect(h.posts.flatMap((p) => p.body.errors.map((e) => e.msg))).toEqual(
      burst,
    );

    expect(h.posts.flatMap((p) => p.body.views).map((v) => v.rt)).toEqual([
      "/",
    ]);

    // The next flush starts keepalive again.
    held = false;
    client.captureError(new Error("next"));
    await client.flush();

    expect(h.posts.map((p) => p.init.keepalive)).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  it("retries views too when the browser is offline: nothing can have arrived", async () => {
    start();

    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    let fail = true;

    h.reply = () => {
      if (fail) throw new TypeError("Failed to fetch");
      return json({ ok: true });
    };

    history.pushState(null, "", "/b");
    await client.flush();
    online.mockReturnValue(true);
    fail = false;
    await h.advance(15_000);
    expect(h.posts.map((p) => p.body.views.length)).toEqual([1, 1]);
  });

  it("does not bring back what consent(false) dropped while a beacon was out", async () => {
    start();

    let answer!: (r: Response) => void;

    h.reply = () =>
      new Promise<Response>((resolve) => (answer = resolve)) as never;

    history.pushState(null, "", "/b");
    client.captureError(new Error("before refusal"));

    const flushing = client.flush();

    await h.advance(0);
    client.consent(false);
    answer(new Response("", { status: 503 }));
    await flushing;
    client.consent(true);
    h.reply = () => json({ ok: true });
    await h.advance(30_000);
    h.hide();
    expect(h.posts).toHaveLength(1);
    expect(h.errors().map((e) => e.msg)).toEqual(["before refusal"]);
    expect(h.beacons.flatMap((b) => b.errors)).toEqual([]);
  });

  it("flush() sends closed views and errors now, not the open view", async () => {
    start();
    history.pushState(null, "", "/two");
    client.captureError(new Error("x"));
    await client.flush();
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0].body.views.map((v) => v.rt)).toEqual(["/"]);
    expect(h.posts[0].body.errors).toHaveLength(1);
  });

  it("puts setUser's id on the envelope", async () => {
    start();
    client.setUser({ id: 123 });
    client.captureError(new Error("x"));
    await client.flush();
    client.setUser(null);
    client.captureError(new Error("y"));
    await client.flush();
    expect(h.posts.map((p) => p.body.uid)).toEqual(["123", undefined]);
  });

  it("ignores a second init and one without a publicKey", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    client.init({} as never);
    expect(warn).toHaveBeenCalled();
    expect(client.currentTraceId()).toBeUndefined();
    start();

    const id = client.currentTraceId();

    start({ publicKey: "pk_other" });
    expect(client.currentTraceId()).toBe(id);
  });
});
