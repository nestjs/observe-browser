import { client } from "./client";
import {
  createHarness,
  ENDPOINT,
  json,
  PUBLIC_KEY,
  start,
  stop,
  type Harness,
} from "./../../test/harness";

const vitals = vi.hoisted(() => ({ subscribed: 0 }));

vi.mock("web-vitals/attribution", () => {
  const on = () => void vitals.subscribed++;

  return { onLCP: on, onFCP: on, onTTFB: on, onINP: on, onCLS: on };
});

let h: Harness;

beforeEach(() => {
  h = createHarness();
  vitals.subscribed = 0;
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

describe("init", () => {
  it("never throws: a release that is no string is made one", () => {
    expect(() =>
      start({
        release: 20261130 as unknown as string,
        environment: 7 as unknown as string,
      }),
    ).not.toThrow();

    h.hide();
    expect(h.beacons[0]).toMatchObject({ rel: "20261130", env: "7" });
  });

  it("undoes what it did and says so when something in the page breaks it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const native = window.fetch;
    const pushState = history.pushState;

    vi.spyOn(performance, "getEntriesByType").mockImplementation(() => {
      throw new Error("not in this browser");
    });

    expect(() => start()).not.toThrow();

    expect(warn).toHaveBeenCalledWith(
      "[observe] init() failed, and the SDK is off:",
      expect.any(Error),
    );

    expect(window.fetch).toBe(native);
    expect(history.pushState).toBe(pushState);
    expect(client.currentTraceId()).toBeUndefined();

    // And can be started once the page is whole again.
    vi.mocked(performance.getEntriesByType).mockRestore();
    start();
    expect(client.currentTraceId()).toBeDefined();
  });

  it("does nothing with enabled: false", () => {
    const native = window.fetch;

    start({ enabled: false });
    expect(window.fetch).toBe(native);
    expect(client.currentTraceId()).toBeUndefined();
    client.captureError(new Error("x"));
    h.hide();
    expect(h.beacons).toEqual([]);
  });

  it("takes a sample rate that is not a number as the default, and warns", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    start({ sampleRate: Number(undefined), errorSampleRate: Number("x") });

    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      "[observe] sampleRate is not a number: using 1",
      "[observe] errorSampleRate is not a number: using 1",
    ]);

    client.captureError(new Error("kept"));
    h.hide();
    expect(h.beacons[0].sr).toBe(1);
    expect(h.errors()).toHaveLength(1);
    expect(h.views()).toHaveLength(1);
  });

  it("ignores a second call, and warns when it names another app", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    start({ debug: true });
    start({ environment: "second" });
    expect(warn).not.toHaveBeenCalled();

    expect(debug).toHaveBeenCalledWith(
      "[observe]",
      "init() called again: ignored",
    );

    client.init({
      publicKey: "pk_another0000000000000000000000000",
      endpoint: ENDPOINT,
    });

    expect(warn).toHaveBeenCalledWith(
      "[observe] init() was called again with another publicKey, and ignored",
    );

    h.hide();
    expect(h.beacons[0].env).toBeUndefined();
  });

  it("takes one add-on of each name", () => {
    const setup = vi.fn();

    start({
      integrations: [
        { name: "twice", setup },
        { name: "twice", setup },
        { name: "other", setup },
      ],
    });

    expect(setup).toHaveBeenCalledTimes(2);
  });
});

describe("close()", () => {
  it("leaves nothing of a send still out to the SDK that starts next", async () => {
    let fail!: (reason: unknown) => void;
    const posts: string[][] = [];

    globalThis.fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        posts.push(
          JSON.parse(String(init!.body)).errors.map(
            (e: { msg: string }) => e.msg,
          ),
        );

        return posts.length == 1
          ? new Promise<Response>((_, reject) => (fail = reject))
          : Promise.resolve(json({ ok: true }));
      },
    ) as typeof fetch;

    start();
    client.captureError(new Error("of the first"));
    void client.flush();
    await h.advance(10);
    expect(posts).toEqual([["of the first"]]);
    client.close();

    // After close(): not kept for a later init.
    client.captureError(new Error("after close"));

    start();
    client.captureError(new Error("of the second"));

    const flushed = client.flush();

    // The first SDK's beacon fails only now, under the second one's send.
    fail(new TypeError("Failed to fetch"));
    await flushed;
    await client.flush();
    h.hide();

    const sentByTheSecond = [
      ...posts.slice(1).flat(),
      ...h.beacons.flatMap((b) => b.errors.map((e) => e.msg)),
    ];

    // Its own error, once: not the first one's again, no back-off from its failure, nothing from in between.
    expect(sentByTheSecond).toEqual(["of the second"]);
  });

  it("sends what is held, gives the page back what init patched, and lets init start again", async () => {
    const native = {
      fetch: window.fetch,
      pushState: history.pushState,
      warn: console.warn,
      send: XMLHttpRequest.prototype.send,
    };

    start();
    expect(window.fetch).not.toBe(native.fetch);
    client.captureError(new Error("before close"));
    client.close();
    expect(h.beacons).toHaveLength(1);
    expect(h.beacons[0].views).toHaveLength(1);
    expect(h.beacons[0].errors.map((e) => e.msg)).toEqual(["before close"]);
    expect(window.fetch).toBe(native.fetch);
    expect(history.pushState).toBe(native.pushState);
    expect(console.warn).toBe(native.warn);
    expect(XMLHttpRequest.prototype.send).toBe(native.send);
    expect(client.currentTraceId()).toBeUndefined();

    // No timer left: nothing more is sent, whatever the page does.
    history.pushState(null, "", "/after");
    await h.advance(60_000);
    h.hide();
    expect(h.posts).toEqual([]);
    expect(h.beacons).toHaveLength(1);

    expect(vitals.subscribed).toBe(5);
    start();

    // web-vitals cannot be unsubscribed from, so it is not subscribed to twice.
    expect(vitals.subscribed).toBe(5);
    h.hide();
    expect(h.beacons).toHaveLength(2);
    expect(h.beacons[1].sid).toBe(h.beacons[0].sid);
    void PUBLIC_KEY;
  });

  it("does nothing before init", () => {
    expect(() => client.close()).not.toThrow();
  });
});
