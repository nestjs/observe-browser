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

describe("what the hooks see", () => {
  it("shows beforeSend a view by readable names, and sends what it returns", async () => {
    const seen: any[] = [];

    start({
      beforeSend(event) {
        seen.push(JSON.parse(JSON.stringify(event)));
        if (event.type != "view") return event;

        return {
          type: "view",
          view: {
            ...event.view,
            route: "/orders/:orderId",
            requests: event.view.requests?.map((r) => ({
              ...r,
              name: r.name.replace("secret", "…"),
            })),
          },
        };
      },
    });

    await fetch("/api/secret/1");
    await h.advance(1500);
    h.hide();

    const view = seen.find((e) => e.type == "view").view;

    expect(Object.keys(view).sort()).toEqual([
      "id",
      "navigation",
      "requests",
      "route",
      "startedAt",
      "url",
    ]);

    expect(view).toMatchObject({ route: "/", url: "/", navigation: "load" });

    expect(view.requests).toEqual([
      {
        name: "GET /api/secret/:id",
        spanId: expect.any(String),
        startOffset: 0,
        duration: 0,
        status: 200,
        method: "GET",
        host: "localhost:3000",
        propagated: 1,
      },
    ]);

    // On the wire: the short keys, with the hook's changes.
    expect(h.views()[0]).toMatchObject({
      rt: "/orders/:orderId",
      nav: "load",
      t: [{ n: "GET /api/…/:id", m: "GET", p: 1 }],
    });

    expect(h.views()[0]).not.toHaveProperty("route");
    expect(h.views()[0]).not.toHaveProperty("requests");
  });

  it("shows beforeSend an error by readable names, frames, breadcrumbs and causes included", () => {
    const seen: any[] = [];

    start({
      beforeSend: (event) => (
        seen.push(JSON.parse(JSON.stringify(event))), event
      ),
    });

    client.addBreadcrumb({ message: "opened the cart", level: "warn" });

    const error = new TypeError("no id", {
      cause: new RangeError("out of range"),
    });

    error.stack =
      "TypeError: no id\n    at render (https://app.test/assets/app.js:10:5)";

    client.captureError(error, { tags: { cart: "c1" } });
    h.hide();

    const shown = seen.find((e) => e.type == "error").error;

    expect(shown).toMatchObject({
      name: "TypeError",
      message: "no id",
      handled: true,
      route: "/",
      url: "/",
      tags: { cart: "c1" },
      frames: [
        {
          function: "render",
          url: "https://app.test/assets/app.js",
          line: 10,
          column: 5,
        },
      ],
      breadcrumbs: [
        { type: "custom", message: "opened the cart", level: "warn", msAgo: 0 },
      ],
      causes: [{ name: "RangeError", message: "out of range" }],
    });

    expect(typeof shown.timestamp).toBe("string");
    expect(shown.viewId).toBe(client.currentTraceId());

    for (const wire of [
      "cls",
      "msg",
      "st",
      "fr",
      "h",
      "at",
      "rt",
      "tg",
      "bc",
      "cz",
      "vid",
    ])
      expect(shown).not.toHaveProperty(wire);

    // Returned as it was: what is sent is what would have been without a hook.
    expect(h.errors()[0]).toMatchObject({
      cls: "TypeError",
      msg: "no id",
      h: true,
      tg: { cart: "c1" },
      fr: [{ fn: "render", u: "https://app.test/assets/app.js", l: 10, c: 5 }],
      bc: [{ k: "custom", m: "opened the cart", lv: "warn", o: 0 }],
      cz: [{ cls: "RangeError", msg: "out of range" }],
    });
  });

  it("sends the same beacon with a hook that changes nothing as with none", async () => {
    const run = async (options: Parameters<typeof start>[0]) => {
      start(options);
      document.body.innerHTML = '<button id="pay">Pay</button>';
      document.querySelector("button")!.click();
      await fetch("/api/orders/1");
      client.captureError(new Error("same"), { tags: { a: 1 } });
      client.span("work", (span) => span.setTag("k", "v"), { op: "ui" });
      history.pushState(null, "", "/next");
      await h.advance(1500);
      h.hide();

      const strip = (x: any): any =>
        JSON.parse(
          JSON.stringify(x, (key, value) =>
            ["id", "vid", "s", "at", "st", "fr", "sid", "pa"].includes(key)
              ? undefined
              : value,
          ),
        );

      const out = strip(h.beacons);

      stop();
      h = createHarness();

      return out;
    };

    const plain = await run({});

    const hooked = await run({
      beforeSend: (e) => e,
      beforeSendSpan: (s) => s,
      beforeBreadcrumb: (b) => b,
    });

    expect(hooked).toEqual(plain);
    expect(plain[0].views.length).toBeGreaterThan(0);
    expect(plain[0].errors).toHaveLength(1);
    expect(plain[0].spans).toHaveLength(1);
  });

  it("shows beforeSendSpan a custom span by readable names", async () => {
    const seen: any[] = [];

    start({
      beforeSendSpan: (span) => (
        seen.push({ ...span }), { ...span, name: "renamed" }
      ),
    });

    const parent = client.startSpan("checkout", {
      op: "cart",
      tags: { step: 1 },
    });

    client.startSpan("pay", { parent }).fail(new RangeError("declined")).end();
    parent.end();
    await client.flush();

    expect(seen[0]).toMatchObject({
      name: "pay",
      parentId: parent.id,
      failed: 1,
      errorName: "RangeError",
      route: "/",
      startOffset: 0,
      duration: 0,
    });

    expect(seen[1]).toMatchObject({
      name: "checkout",
      op: "cart",
      spanId: parent.id,
      tags: { step: 1 },
    });

    expect(seen[1].viewId).toBe(client.currentTraceId());

    expect(h.spans().map((s) => [s.n, s.pa, s.f, s.fc])).toEqual([
      ["renamed", parent.id, 1, "RangeError"],
      ["renamed", undefined, undefined, undefined],
    ]);
  });
});
