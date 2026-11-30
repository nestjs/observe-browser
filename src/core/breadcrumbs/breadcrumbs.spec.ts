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

afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

/** The breadcrumbs of the one error sent. */
const trailOf = () => {
  h.hide();

  const errors = h.errors();

  expect(errors).toHaveLength(1);

  return errors[0].bc;
};

describe("the ring", () => {
  it("keeps the newest 30, oldest first", () => {
    start();
    for (let i = 0; i < 40; i++) client.addBreadcrumb({ message: `step ${i}` });
    client.captureError(new Error("x"));

    const bc = trailOf()!;

    expect(bc).toHaveLength(30);

    expect(bc.map((b) => b.m)).toEqual(
      Array.from({ length: 30 }, (_, i) => `step ${i + 10}`),
    );

    expect(bc[0]).toEqual({ k: "custom", o: 0, m: "step 10", lv: "info" });
  });

  it("takes a lower max, never a higher one", () => {
    start({ breadcrumbs: { max: 3 } });
    for (let i = 0; i < 5; i++) client.addBreadcrumb({ message: `${i}` });
    client.captureError(new Error("x"));
    expect(trailOf()!.map((b) => b.m)).toEqual(["2", "3", "4"]);

    stop();
    h = createHarness();
    start({ breadcrumbs: { max: 500 } });
    for (let i = 0; i < 40; i++) client.addBreadcrumb({ message: `${i}` });
    client.captureError(new Error("y"));
    expect(trailOf()).toHaveLength(30);
  });

  it("gives each its ms before the error, and leaves off what is an hour old", async () => {
    start();
    client.addBreadcrumb({ message: "old" });
    await h.advance(3_600_000);
    client.addBreadcrumb({ message: "a", level: "warn" });
    await h.advance(100);
    client.addBreadcrumb({ message: "b", level: "error" });
    await h.advance(250);
    client.addBreadcrumb({ message: "c" });
    await h.advance(650);
    client.captureError(new Error("x"));

    expect(trailOf()).toEqual([
      { k: "custom", o: 1000, m: "a", lv: "warn" },
      { k: "custom", o: 900, m: "b", lv: "error" },
      { k: "custom", o: 650, m: "c", lv: "info" },
    ]);
  });

  it("shares one trail across errors, each with its own offsets", async () => {
    start();
    client.addBreadcrumb({ message: "first" });
    await h.advance(50);
    client.captureError(new Error("one"));
    await h.advance(50);
    client.captureError(new Error("two"));
    h.hide();

    expect(h.errors().map((e) => e.bc)).toEqual([
      [{ k: "custom", o: 50, m: "first", lv: "info" }],
      [{ k: "custom", o: 100, m: "first", lv: "info" }],
    ]);
  });

  it("still splits beacons within 64 KiB when every error carries 30 breadcrumbs", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    start();
    for (let i = 0; i < 30; i++) console.warn(`${i} `.padEnd(250, "ż"));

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
    expect(h.errors().map((e) => e.bc!.length)).toEqual(Array(20).fill(30));
    expect(h.errors()[19].bc![29].m).toHaveLength(200);
  });

  it("sends no bc for an error with nothing before it", () => {
    start();
    client.captureError(new Error("x"));
    h.hide();
    expect(h.errors()[0]).not.toHaveProperty("bc");
  });
});

describe("clicks", () => {
  it("records the element clicked, before the page's handler throws", () => {
    start();
    document.body.innerHTML = `<form id="checkout"><div class="actions"><button type="button" class="btn primary" data-test="pay">Pay €100 for jane@example.com</button></div></form>`;

    const button = document.querySelector("button")!;

    button.addEventListener("click", () =>
      client.captureError(new Error("pay failed")),
    );

    button.click();

    const bc = trailOf()!;

    expect(bc).toEqual([
      {
        k: "click",
        o: 0,
        m: "form#checkout>div.actions>button.btn.primary[data-test=pay]",
      },
    ]);

    expect(JSON.stringify(bc)).not.toMatch(/Pay|jane|€/);
  });

  it("never reads what an input holds", () => {
    start();
    document.body.innerHTML = `<label class="f"><input name="card" class="cc" value="4111 1111 1111 1111" /></label>`;

    const input = document.querySelector("input")!;

    input.value = "4242 4242 4242 4242";
    input.click();
    client.captureError(new Error("x"));

    const bc = trailOf()!;

    expect(bc[0].m).toBe("label.f>input.cc[name=card]");
    expect(JSON.stringify(bc)).not.toMatch(/4111|4242/);
  });

  it("can be turned off", () => {
    start({ breadcrumbs: { clicks: false } });
    document.body.innerHTML = `<button>x</button>`;
    document.querySelector("button")!.click();
    client.captureError(new Error("x"));
    expect(trailOf()).toBeUndefined();
  });
});

describe("console", () => {
  it("records warn and error by default, as the page still sees them", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    start();

    const order = { email: "jane@example.com" };

    console.warn("Order total missing", order, 42);
    console.error(new TypeError("bad total"));
    console.info("not recorded");
    expect(warn).toHaveBeenCalledWith("Order total missing", order, 42);
    expect(error).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("not recorded");
    client.captureError(new Error("x"));

    // An object is a placeholder, never serialised: it may be the user's data.
    expect(trailOf()).toEqual([
      { k: "console", o: 0, m: "Order total missing {…} 42", lv: "warn" },
      { k: "console", o: 0, m: "TypeError: bad total", lv: "error" },
    ]);
  });

  it("records the levels asked for, or none", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    start({ breadcrumbs: { console: ["log"] } });
    console.log("hello", [1, 2]);
    console.warn("not this one");
    client.captureError(new Error("x"));

    expect(trailOf()).toEqual([
      { k: "console", o: 0, m: "hello […]", lv: "log" },
    ]);

    stop();
    h = createHarness();

    const before = console.warn;

    start({ breadcrumbs: { console: false } });
    expect(console.warn).toBe(before);
  });

  it("puts the original methods back on teardown", () => {
    const methods = ["log", "info", "warn", "error"] as const;
    const originals = methods.map((m) => console[m]);

    start({ breadcrumbs: { console: [...methods] } });
    expect(methods.map((m) => console[m])).not.toEqual(originals);
    stop();
    expect(methods.map((m) => console[m])).toEqual(originals);
  });

  it("records nothing a console call makes while it is being recorded", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    start();

    const error = new Error("e");

    error.toString = () => {
      console.warn("inside toString");
      return "Custom: printed";
    };

    console.warn(error);
    expect(warn.mock.calls).toEqual([["inside toString"], [error]]);
    client.captureError(new Error("x"));

    expect(trailOf()).toEqual([
      { k: "console", o: 0, m: "Custom: printed", lv: "warn" },
    ]);
  });

  it("never records the SDK's own lines, nor recurses through beforeSend", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});

    start({
      debug: true,
      breadcrumbs: { console: ["warn", "error", "log", "info"] },
      beforeSend(event) {
        console.warn("[observe] filtering", event.type);
        console.error("logged inside beforeSend");

        return event;
      },
    });

    console.warn("[observe] something of ours");
    client.captureError(new Error("x"));
    client.captureError(new Error("y"));
    h.hide();
    expect(warn).toHaveBeenCalledWith("[observe] something of ours");

    const [x, y] = h.errors();

    expect(x.bc).toBeUndefined();

    // What beforeSend logged while filtering x is page logging, kept for y.
    expect(y.bc).toEqual([
      { k: "console", o: 0, m: "logged inside beforeSend", lv: "error" },
    ]);
  });

  it("shows an object as {…} and an array as […], never what they hold", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    start();

    const user = { email: "jane@example.com" };

    console.warn(
      "objects",
      user,
      [user],
      new Map([["k", user]]),
      () => user.email,
      null,
      undefined,
      0,
    );

    console.warn(
      new RangeError("total out of range"),
      "and",
      Object.assign(new Error("aborted"), { name: "AbortError" }),
    );

    client.addBreadcrumb({ message: user as any });
    client.captureError(new Error("x"));

    expect(trailOf()!.map((b) => b.m)).toEqual([
      "objects {…} […] {…} {…} null undefined 0",
      "RangeError: total out of range and AbortError: aborted",
      "{…}",
    ]);

    expect(JSON.stringify(h.errors())).not.toContain("jane@example.com");
  });

  it("leaves a console line that printed the error out of its own trail, not the next one's", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    start();

    const caught = new TypeError("price missing");

    console.error(new Error("an earlier one"));

    // React logs what a boundary caught before the boundary reports it.
    console.error(caught);
    console.error("context:", caught);
    client.captureError(caught, { handled: false });
    client.captureError(new Error("next"));
    h.hide();

    expect(h.errors().map((e) => e.bc!.map((b) => b.m))).toEqual([
      ["Error: an earlier one"],
      [
        "Error: an earlier one",
        "TypeError: price missing",
        "context: TypeError: price missing",
      ],
    ]);
  });

  it("survives arguments that have no string form", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    start();
    console.warn(Object.create(null), Symbol("s"));

    console.warn({
      toString() {
        throw new Error("no");
      },
    });

    client.captureError(new Error("x"));
    expect(trailOf()!.map((b) => b.m)).toEqual(["{…} Symbol(s)", "{…}"]);
  });
});

describe("fetch and XHR", () => {
  it("records method, path as requested, status and duration - never the query", async () => {
    // Every request takes 312 ms; once `fail` is set, the network is gone.
    let fail = false;

    globalThis.fetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 312));
      if (fail) throw new TypeError("Failed to fetch");

      return new Response("", { status: 500 });
    }) as typeof fetch;

    start();

    const call = fetch("/api/orders/8812?token=abc", { method: "post" });

    await h.advance(312);
    await call;
    fail = true;

    const failing = fetch(
      "https://api.example.com/v1/cart;jsessionid=XYZ?page=2",
    ).catch(() => {});

    const own = fetch(`${ENDPOINT}/browser/v1/other`).catch(() => {});

    await h.advance(312);
    await Promise.all([failing, own]);
    client.captureError(new Error("x"));

    expect(trailOf()).toEqual([
      { k: "fetch", o: 312, m: "POST /api/orders/8812", sc: 500, d: 312 },
      {
        k: "fetch",
        o: 0,
        m: "GET /v1/cart;jsessionid=%5BREDACTED%5D",
        sc: 0,
        d: 312,
      },
    ]);
  });

  it("records an XHR before an error its onload handler throws", async () => {
    const proto = XMLHttpRequest.prototype;

    vi.spyOn(proto, "open").mockImplementation(() => {});
    vi.spyOn(proto, "setRequestHeader").mockImplementation(() => {});

    vi.spyOn(proto, "send").mockImplementation(function (this: XMLHttpRequest) {
      setTimeout(() => {
        Object.defineProperty(this, "status", {
          value: 404,
          configurable: true,
        });

        Object.defineProperty(this, "readyState", {
          value: 4,
          configurable: true,
        });

        this.dispatchEvent(new Event("readystatechange"));
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      }, 40);
    });

    start();

    const xhr = new XMLHttpRequest();

    xhr.onload = () => client.captureError(new Error("no such order"));
    xhr.open("GET", "/api/orders/7?x=1");
    xhr.send();
    await h.advance(40);

    expect(trailOf()).toEqual([
      { k: "fetch", o: 0, m: "GET /api/orders/7", sc: 404, d: 40 },
    ]);
  });

  it("can be turned off, and leaves ignoreUrls alone", async () => {
    start({ ignoreUrls: ["/health"] });
    await fetch("/health");
    client.captureError(new Error("x"));
    expect(trailOf()).toBeUndefined();

    stop();
    h = createHarness();
    start({ breadcrumbs: { fetch: false } });
    await fetch("/api/x");
    client.captureError(new Error("y"));
    expect(trailOf()).toBeUndefined();
  });
});

describe("navigations", () => {
  it("names both ends by the route templates set after the change", () => {
    start();
    history.pushState(null, "", "/products/how-we-ship-2026");
    client.setRoute("/products/:slug");
    history.pushState(null, "", "/checkout?step=2");
    history.replaceState(null, "", "/checkout?step=3"); // same view: no breadcrumb

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );

    client.captureError(new Error("x"));

    expect(trailOf()!.map((b) => [b.k, b.m])).toEqual([
      ["nav", "/ → /products/:slug"],
      ["nav", "/products/:slug → /checkout"],
      ["nav", "/checkout → /checkout"],
    ]);
  });

  it("can be turned off", () => {
    start({ breadcrumbs: { navigation: false } });
    history.pushState(null, "", "/a");
    client.captureError(new Error("x"));
    expect(trailOf()).toBeUndefined();
  });
});

describe("masking and beforeSend", () => {
  it("masks URLs in every message, then cuts it to 200 characters", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    start();
    console.error("GET https://api.test/me?access_token=abc&page=2 failed");

    client.addBreadcrumb({
      message: `see https://app.test/reset?token=t ${"x".repeat(300)}`,
    });

    client.addBreadcrumb({
      message: "x".repeat(190) + " https://a.test/?sig=1",
    });

    client.captureError(new Error("x"));

    const [log, custom, cut] = trailOf()!;

    expect(log.m).toBe(
      "GET https://api.test/me?access_token=%5BREDACTED%5D&page=2 failed",
    );

    expect(custom.m).toMatch(
      /^see https:\/\/app\.test\/reset\?token=%5BREDACTED%5D x+$/,
    );

    expect(custom.m).toHaveLength(200);
    expect(cut.m).not.toContain("sig=1");
    expect(cut.m).toHaveLength(200);
  });

  it("lets beforeSend scrub or drop the trail with the error", () => {
    start({
      beforeSend(event) {
        if (event.type !== "error") return event;
        if (event.error.message === "drop") return null;

        return {
          ...event,
          error: {
            ...event.error,
            breadcrumbs: event.error.breadcrumbs?.filter(
              (b) => b.type !== "custom",
            ),
          },
        };
      },
    });

    document.body.innerHTML = `<button class="go">Go</button>`;
    document.querySelector("button")!.click();
    client.addBreadcrumb({ message: "secret coupon" });
    client.captureError(new Error("drop"));
    client.captureError(new Error("keep"));
    h.hide();

    expect(h.errors().map((e) => [e.msg, e.bc?.map((b) => b.k)])).toEqual([
      ["keep", ["click"]],
    ]);
  });
});

describe("beforeBreadcrumb", () => {
  it("edits or drops each breadcrumb as it is recorded, and drops what it throws on", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const seen: unknown[] = [];

    start({
      beforeBreadcrumb(crumb) {
        seen.push(crumb);

        if (crumb.type == "console" && crumb.message.includes("secret"))
          return null;

        if (crumb.type == "custom" && crumb.message == "throw")
          throw new Error("a bug in the hook");

        if (crumb.type == "click") return { ...crumb, message: "button.pay" };

        return crumb;
      },
    });

    document.body.innerHTML = `<div><button id="go" class="go">Go</button></div>`;
    document.querySelector("button")!.click();
    console.warn("a secret value");
    console.warn("kept");
    client.addBreadcrumb({ message: "throw" });
    await fetch("/api/orders/1");
    client.captureError(new Error("x"));

    expect(trailOf()!.map((b) => [b.k, b.m])).toEqual([
      ["click", "button.pay"],
      ["console", "kept"],
      ["fetch", "GET /api/orders/1"],
    ]);

    // It runs once per breadcrumb, when recorded: not per error that takes it.
    // The hook sees readable names; the wire above keeps its short keys.
    expect(seen).toEqual([
      { type: "click", message: "button#go.go" },
      { type: "console", message: "a secret value", level: "warn" },
      { type: "console", message: "kept", level: "warn" },
      { type: "custom", message: "throw", level: "info" },
      { type: "fetch", message: "GET /api/orders/1", status: 200, duration: 0 },
    ]);
  });

  it("names a navigation it kept unchanged by the templates set after it, and keeps one it changed as changed", () => {
    start({
      beforeBreadcrumb: (crumb) =>
        crumb.message.includes("/admin")
          ? { ...crumb, message: "→ admin" }
          : crumb,
    });

    history.pushState(null, "", "/products/how-we-ship-2026");
    client.setRoute("/products/:slug");
    history.pushState(null, "", "/admin/users");
    client.setRoute("/admin/:section");
    client.captureError(new Error("x"));

    expect(trailOf()!.map((b) => b.m)).toEqual([
      "/ → /products/:slug",
      "→ admin",
    ]);
  });

  it("keeps every view when a hook calls flush(), which does nothing from inside one", async () => {
    start({
      beforeSend(event) {
        void client.flush();
        return event;
      },
    });

    history.pushState(null, "", "/b");
    client.captureError(new Error("x"));
    await h.advance(6000);
    h.hide();
    expect(h.views().map((v) => v.rt)).toEqual(["/", "/b"]);
    expect(h.errors().map((e) => e.msg)).toEqual(["x"]);
  });

  it("drops what a hook sets off itself rather than let it past the hooks", () => {
    start({
      beforeSend(event) {
        if (event.type == "error")
          client.captureError(new Error("from inside beforeSend"));

        return event;
      },
    });

    client.captureError(new Error("x"));
    h.hide();
    expect(h.errors().map((e) => e.msg)).toEqual(["x"]);
  });
});

describe("consent and sampling", () => {
  it("holds the trail while consent is pending and sends it with errors once granted", async () => {
    start({ consent: "pending" });
    client.addBreadcrumb({ message: "before consent" });
    client.captureError(new Error("held"));
    client.consent(true);
    await h.advance(6000);

    expect(h.errors().map((e) => e.bc?.map((b) => b.m))).toEqual([
      ["before consent"],
    ]);
  });

  it("drops the trail on refusal and records nothing after", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    start();
    client.addBreadcrumb({ message: "before refusal" });
    client.consent(false);
    client.addBreadcrumb({ message: "after refusal" });
    console.warn("after refusal");
    client.consent(true);
    client.captureError(new Error("x"));
    expect(trailOf()).toBeUndefined();
  });

  it("records nothing for an unsampled session", () => {
    start({ sampleRate: 0 });
    client.addBreadcrumb({ message: "x" });
    client.captureError(new Error("x"));
    h.hide();
    expect(h.errors()).toEqual([]);
  });

  it("does nothing at all with breadcrumbs: false", () => {
    const warn = console.warn;

    start({ breadcrumbs: false });
    expect(console.warn).toBe(warn);
    document.body.innerHTML = `<button>x</button>`;
    document.querySelector("button")!.click();
    client.addBreadcrumb({ message: "x" });
    history.pushState(null, "", "/b");
    client.captureError(new Error("x"));
    expect(trailOf()).toBeUndefined();
  });

  it("is a no-op before init", () => {
    expect(() => client.addBreadcrumb({ message: "early" })).not.toThrow();
    start();
    client.captureError(new Error("x"));
    expect(trailOf()).toBeUndefined();
  });
});
