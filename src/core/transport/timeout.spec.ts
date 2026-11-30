import { client } from "../client";
import {
  createHarness,
  INGEST_URL,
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

afterEach(() => {
  stop();
  delete (globalThis as any).Zone;
  document.body.innerHTML = "";

  Object.defineProperty(document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
});

describe("a send that gets no reply", () => {
  /** An ingest that takes a request and never answers it, unless the request is aborted. */
  function silentIngest() {
    const sent: { aborted: boolean }[] = [];

    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== INGEST_URL)
        return Promise.resolve(new Response("{}"));

      const request = { aborted: false };

      sent.push(request);

      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          request.aborted = true;
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }) as typeof fetch;

    return sent;
  }

  it("is given up after 15 seconds, so flush() settles and the next send is not held behind it", async () => {
    const sent = silentIngest();

    start();
    client.captureError(new Error("held"));

    let settled = false;

    void client.flush().then(() => (settled = true));
    await h.advance(14_000);
    expect(sent).toEqual([{ aborted: false }]);
    expect(settled).toBe(false);
    await h.advance(1_000);
    expect(sent).toEqual([{ aborted: true }]);
    expect(settled).toBe(true);

    // The error is tried again, after the back-off a failure gets.
    await h.advance(15_000);
    expect(sent).toHaveLength(2);
  });

  it("does not stop the page's last beacon: a hide during the wait after a failure still sends", async () => {
    start();

    h.reply = () => {
      throw new TypeError("Failed to fetch");
    };

    history.pushState(null, "", "/b");
    client.captureError(new Error("kept"));
    await client.flush();
    expect(h.posts).toHaveLength(1);

    // Within the 10 s back-off: nothing by fetch, but the page is being left.
    await h.advance(2_000);
    h.hide();
    expect(h.beacons).toHaveLength(1);
    expect(h.beacons[0].errors.map((e) => e.msg)).toEqual(["kept"]);
    expect(h.beacons[0].views.map((v) => v.rt)).toEqual(["/b"]);
  });

  it("still holds the hide-time flush back while the API asked for a pause", async () => {
    start();
    h.reply = () => json({ ok: true, pauseSeconds: 60 });
    history.pushState(null, "", "/b");
    await client.flush();
    client.captureError(new Error("paused"));
    h.hide();
    expect(h.beacons).toEqual([]);
  });
});
