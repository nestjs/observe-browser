import { client, STORAGE_KEY } from "../client";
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

describe("session and consent", () => {
  it("keeps the session in sessionStorage and reuses it on the next page", async () => {
    start();

    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY)!);

    expect(stored).toMatchObject({ id: expect.stringMatching(/^s_/), sr: 1 });
    expect(stored.r).toBeGreaterThanOrEqual(0);
    stop();
    h = createHarness();
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    start();
    client.captureError(new Error("x"));
    await client.flush();
    expect(h.posts[0].body.sid).toBe(stored.id);
  });

  it("holds everything in memory while consent is pending, and sends once granted", async () => {
    start({ consent: "pending" });
    history.pushState(null, "", "/a");
    client.captureError(new Error("held"));
    await h.advance(20_000);
    h.hide();
    expect(h.posts).toHaveLength(0);
    expect(h.beacons).toHaveLength(0);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();

    client.consent(true);
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBeNull();
    await h.advance(6000);
    expect(h.views().map((v) => v.rt)).toEqual(["/"]);
    expect(h.errors().map((e) => e.msg)).toEqual(["held"]);
  });

  it("drops what it holds and stores nothing once consent is refused", async () => {
    start();
    client.captureError(new Error("dropped"));
    client.consent(false);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    history.pushState(null, "", "/after");
    client.captureError(new Error("ignored"));
    await fetch("/api/x");
    await h.advance(20_000);
    h.hide();
    expect(h.posts).toHaveLength(0);
    expect(h.beacons).toHaveLength(0);
    expect(h.calls[0].headers.get("traceparent")).toBeNull();
  });

  it("sends nothing for an unsampled session but still propagates, unsampled", async () => {
    start({ sampleRate: 0 });
    await fetch("/api/orders/1");
    client.captureError(new Error("x"));
    history.pushState(null, "", "/b");
    await h.advance(20_000);
    h.hide();
    expect(h.posts).toHaveLength(0);
    expect(h.beacons).toHaveLength(0);
    expect(h.calls[0].headers.get("traceparent")).toMatch(/-00$/);
  });
});
