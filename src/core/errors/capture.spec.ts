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

afterEach(() => stop());

describe("errors", () => {
  it("does no work for an error past the page's 100: not even reading its stack", () => {
    start();

    for (let i = 0; i < 100; i++)
      client.captureError(new Error(`distinct ${i}`));

    let read = 0;

    const late = {
      name: "Error",
      message: "late",
      get stack() {
        read++;
        return "Error: late\n    at f (https://app.test/a.js:1:1)";
      },
    };

    client.captureError(late);

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Uncaught Error: later",
        filename: "https://app.test/b.js",
        lineno: 1,
        colno: 1,
      }),
    );

    expect(read).toBe(0);
    h.hide();
    expect(h.errors()).toHaveLength(100);
  });

  it("captures uncaught errors with their frames, view and route", async () => {
    start();
    history.pushState(null, "", "/orders/9");

    const error = new TypeError(
      "Cannot read properties of undefined (reading 'id')",
    );

    error.stack = `TypeError: Cannot read properties of undefined (reading 'id')
    at renderOrder (https://app.example.com/assets/index-3f9c2a.js?v=1&token=t:1:18234)
    at https://app.example.com/assets/index-3f9c2a.js:1:500`;

    window.dispatchEvent(
      new ErrorEvent("error", { error, message: error.message }),
    );

    // The same error reaching another handler is not reported twice.
    client.captureError(error);
    h.hide();

    expect(h.errors()).toEqual([
      {
        vid: client.currentTraceId(),
        cls: "TypeError",
        msg: "Cannot read properties of undefined (reading 'id')",
        // URLs in the raw stack are masked as the frames' are.
        st: error.stack!.replace("token=t:", "token=%5BREDACTED%5D:"),
        fr: [
          {
            fn: "renderOrder",
            u: "https://app.example.com/assets/index-3f9c2a.js?v=1&token=%5BREDACTED%5D",
            l: 1,
            c: 18234,
          },
          {
            fn: "?",
            u: "https://app.example.com/assets/index-3f9c2a.js",
            l: 1,
            c: 500,
          },
        ],
        h: false,
        at: expect.any(String),
        rt: "/orders/:id",
        url: "/orders/9",
        bc: [{ k: "nav", o: 0, m: "/ → /orders/:id" }],
      },
    ]);
  });

  it("sends the cause chain, nearest first, three deep, masked and cut", () => {
    start();

    const root = new TypeError(
      `Failed to fetch https://api.test/me?token=t ${"x".repeat(600)}`,
    );

    root.stack = `TypeError: Failed to fetch\n${"    at loadMe (https://app.test/a.js?sig=s:1:10)\n".repeat(40)}`;

    const middle = new Error("profile load failed", { cause: root });

    middle.name = "ProfileError";

    middle.stack =
      "ProfileError: profile load failed\n    at loadProfile (https://app.test/a.js:2:20)";

    const top = new Error("page render failed", {
      cause: new Error("render failed", { cause: middle }),
    });

    // A fourth link is past the chain's depth.
    (root as any).cause = new Error("too deep");
    client.captureError(top);

    // A chain ends at the first cause that is no error.
    client.captureError(new Error("timed out", { cause: "ETIMEDOUT" }));
    h.hide();

    const [first, second] = h.errors();

    expect(first.cz!.map((c) => [c.cls, c.msg.slice(0, 26)])).toEqual([
      ["Error", "render failed"],
      ["ProfileError", "profile load failed"],
      ["TypeError", "Failed to fetch https://ap"],
    ]);

    const cause = first.cz![2];

    expect(cause.msg).toHaveLength(512);
    expect(cause.msg).toContain("token=%5BREDACTED%5D");
    expect(cause.st!.length).toBe(2048);
    expect(cause.st).not.toContain("sig=s");
    expect(cause.fr).toHaveLength(10);

    expect(cause.fr![0]).toEqual({
      fn: "loadMe",
      u: "https://app.test/a.js?sig=%5BREDACTED%5D",
      l: 1,
      c: 10,
    });

    expect(first.cz![1]).toEqual({
      cls: "ProfileError",
      msg: "profile load failed",
      st: middle.stack,
      fr: [{ fn: "loadProfile", u: "https://app.test/a.js", l: 2, c: 20 }],
    });

    expect(second).not.toHaveProperty("cz");
  });

  it("gives frames the debug id their script registered, matched on the masked URL, and rebuilds the map as scripts register", () => {
    const A = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9";
    const B = "1b2c3d4e-5f60-7182-93a4-b5c6d7e8f9a0";

    const ids = ((globalThis as any).__observeDebugIds = {
      // V8's stack for the registration line, and SpiderMonkey's.
      [`Error\n    at https://app.test/a.js?token=t:9:1\n    at https://app.test/a.js?token=t:9:200`]:
        A,
    } as Record<string, string>);

    try {
      start();

      const error = new Error("x", { cause: new Error("y") });

      error.stack =
        "Error: x\n    at f (https://app.test/a.js?token=t:1:2)\n    at g (https://app.test/b.js:3:4)";

      (error.cause as Error).stack =
        "Error: y\n    at h (https://app.test/b.js:5:6)";

      client.captureError(error);
      ids["@https://app.test/b.js:1:1\n"] = B;

      const again = new Error("z");

      again.stack = error.stack;
      client.captureError(again);
      h.hide();

      const [first, second] = h.errors();

      expect(first.fr!.map((f) => f.di)).toEqual([A, undefined]);
      expect(first.cz![0].fr![0].di).toBeUndefined();
      expect(second.fr!.map((f) => f.di)).toEqual([A, B]);
    } finally {
      delete (globalThis as any).__observeDebugIds;
    }
  });

  it("sends the page's URL when the error happened, masked, and the referrer as a resource", () => {
    Object.defineProperty(document, "referrer", {
      value: "https://www.google.com/search?q=orders&token=t",
      configurable: true,
    });

    try {
      start();
      history.replaceState(null, "", "/orders/9?coupon=X&access_token=abc#tab");
      client.captureError(new Error("one"));

      Object.defineProperty(document, "referrer", {
        value: `${location.origin}/cart?id=1`,
        configurable: true,
      });

      client.captureError(new Error("two"));

      Object.defineProperty(document, "referrer", {
        value: "",
        configurable: true,
      });

      client.captureError(new Error("three"));
      h.hide();

      expect(h.errors().map((e) => [e.url, e.ref])).toEqual([
        [
          "/orders/9?coupon=X&access_token=%5BREDACTED%5D#tab",
          "https://www.google.com/search",
        ],
        ["/orders/9?coupon=X&access_token=%5BREDACTED%5D#tab", "/cart"],
        ["/orders/9?coupon=X&access_token=%5BREDACTED%5D#tab", undefined],
      ]);

      expect(h.errors()[2]).not.toHaveProperty("ref");
    } finally {
      delete (document as any).referrer;
    }
  });

  it("masks sensitive query values in messages and stacks, Firefox's too", () => {
    start();

    const error = new Error(
      "GET https://api.test/me?access_token=abc&x=1 failed",
    );

    error.stack =
      "load@https://app.test/a.js?sig=zz:4:2\n@https://app.test/a.js line 3 > eval:1:1";

    client.captureError(error);
    h.hide();

    const [sent] = h.errors();

    expect(sent.msg).toBe(
      "GET https://api.test/me?access_token=%5BREDACTED%5D&x=1 failed",
    );

    expect(sent.st).toBe(
      "load@https://app.test/a.js?sig=%5BREDACTED%5D:4:2\n@https://app.test/a.js line 3 > eval:1:1",
    );

    expect(sent.fr![0]).toEqual({
      fn: "load",
      u: "https://app.test/a.js?sig=%5BREDACTED%5D",
      l: 4,
      c: 2,
    });
  });

  it("captures unhandled rejections, Error or not", () => {
    start();

    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: new RangeError("bad"),
      }),
    );

    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: "plain",
      }),
    );

    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: { code: 7 },
      }),
    );

    h.hide();

    expect(h.errors().map((e) => [e.cls, e.msg, e.h])).toEqual([
      ["RangeError", "bad", false],
      ["UnhandledRejection", "plain", false],
      ["UnhandledRejection", '{"code":7}', false],
    ]);
  });

  it("captureError is handled, with tags, unless told otherwise", () => {
    start();

    client.captureError(new Error("one"), {
      tags: { feature: "checkout", attempt: 3 },
    });

    client.captureError(new Error("two"), { handled: false });
    h.hide();

    expect(h.errors().map((e) => [e.msg, e.h, e.tg])).toEqual([
      ["one", true, { feature: "checkout", attempt: "3" }],
      ["two", false, undefined],
    ]);
  });

  it("reads an error event that carries no error object", () => {
    start();

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Uncaught TypeError: x is not a function",
        filename: "https://app.test/a.js",
        lineno: 3,
        colno: 9,
      }),
    );

    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    h.hide();

    expect(h.errors()).toEqual([
      expect.objectContaining({
        cls: "TypeError",
        msg: "x is not a function",
        fr: [{ fn: "?", u: "https://app.test/a.js", l: 3, c: 9 }],
      }),
    ]);
  });

  it("deduplicates and samples an error event without an error object as any error", () => {
    const event = () =>
      new ErrorEvent("error", {
        message: "Uncaught TypeError: x is not a function",
        filename: "https://app.test/a.js",
        lineno: 3,
        colno: 9,
      });

    start();

    // The same report twice in a row (two listeners, a framework's and the page's) is one error.
    window.dispatchEvent(event());
    window.dispatchEvent(event());
    h.hide();
    expect(h.errors()).toHaveLength(1);

    stop();
    h = createHarness();
    start({ errorSampleRate: 0 });
    window.dispatchEvent(event());
    h.hide();
    expect(h.errors()).toEqual([]);
  });

  it("applies ignoreErrors, ignoreUrls and errorSampleRate", () => {
    start({
      ignoreErrors: ["ResizeObserver loop", /^NetworkError/],
      ignoreUrls: [/^chrome-extension:/],
    });

    client.captureError(new Error("ResizeObserver loop limit exceeded"));

    const net = new Error("x");

    net.name = "NetworkError";
    client.captureError(net);

    const ext = new Error("from an extension");

    ext.stack =
      "Error: from an extension\n    at chrome-extension://abc/content.js:1:1";

    client.captureError(ext);
    client.captureError(new Error("kept"));
    h.hide();
    expect(h.errors().map((e) => e.msg)).toEqual(["kept"]);

    stop();
    h = createHarness();
    start({ errorSampleRate: 0 });
    client.captureError(new Error("sampled out"));
    h.hide();
    expect(h.errors()).toEqual([]);
  });

  it("keeps only errors whose top frame is in a script allowUrls names, and those with no frames", () => {
    start({
      allowUrls: ["https://app.test/assets/", /cdn\.app\.test/],
      ignoreUrls: ["/assets/vendor-"],
    });

    const at = (url: string) => {
      const error = new Error(`at ${url}`);

      error.stack = `Error: at ${url}\n    at f (${url}:1:1)`;

      return error;
    };

    window.dispatchEvent(
      new ErrorEvent("error", {
        error: at("https://widget.test/w.js"),
        message: "x",
      }),
    );

    client.captureError(at("https://app.test/assets/index-1.js"));
    client.captureError(at("https://cdn.app.test/c.js"));
    client.captureError(at("https://app.test/assets/vendor-2.js"));
    client.captureError("no stack at all");
    h.hide();

    expect(h.errors().map((e) => e.msg)).toEqual([
      "at https://app.test/assets/index-1.js",
      "at https://cdn.app.test/c.js",
      "no stack at all",
    ]);

    // What allowUrls drops is no error at all: no crash either.
    expect(h.crashes()).toEqual([]);
  });

  it("lets beforeSend change or drop views and errors, and drops what it throws on", () => {
    start({
      beforeSend(event) {
        if (event.type === "error") {
          if (event.error.message === "drop") return null;
          if (event.error.message === "throw") throw new Error("filter bug");

          return {
            type: "error",
            error: { ...event.error, message: "[scrubbed]" },
          };
        }

        return { type: "view", view: { ...event.view, url: "/scrubbed" } };
      },
    });

    client.captureError(new Error("drop"));
    client.captureError(new Error("throw"));
    client.captureError(new Error("secret@example.com"));
    h.hide();
    expect(h.errors().map((e) => e.msg)).toEqual(["[scrubbed]"]);
    expect(h.views()[0].url).toBe("/scrubbed");
  });

  it("caps the same error at five per view", () => {
    start();
    for (let i = 0; i < 8; i++) client.captureError(new Error("loop"));
    h.hide();
    expect(h.errors()).toHaveLength(5);
  });

  it("counts a view's errors in ec, caught any way, once beforeSend kept them", async () => {
    start({
      beforeSend: (event) =>
        event.type == "error" && event.error.message == "drop" ? null : event,
    });

    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("uncaught"),
        message: "uncaught",
      }),
    );

    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: new RangeError("rejected"),
      }),
    );

    client.captureError(new Error("handled"));
    client.captureError(new Error("drop"));

    // The errors leave on the next flush; their view only once it closes.
    await h.advance(6000);

    expect(h.errors().map((e) => e.msg)).toEqual([
      "uncaught",
      "rejected",
      "handled",
    ]);

    expect(h.views()).toEqual([]);

    history.pushState(null, "", "/orders/1");

    // Five of the same per view are sent, so five are counted.
    for (let i = 0; i < 7; i++) client.captureError(new Error("loop"));
    client.captureError(new Error("ignored"), { tags: {} });
    history.pushState(null, "", "/quiet");
    await h.advance(6000);
    h.hide();

    expect(h.views().map((v) => [v.rt, v.ec])).toEqual([
      ["/", 3],
      ["/orders/:id", 6],
      ["/quiet", undefined],
    ]);

    expect(h.views()[2]).not.toHaveProperty("ec");
    expect(h.errors()).toHaveLength(9);
  });

  it("leaves ec off for errors it does not send", () => {
    start({ ignoreErrors: ["noise"], errorSampleRate: 1 });
    client.captureError(new Error("noise from an extension"));
    h.hide();
    expect(h.errors()).toEqual([]);
    expect(h.views()[0]).not.toHaveProperty("ec");
  });
});
