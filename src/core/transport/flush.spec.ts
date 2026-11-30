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

afterEach(() => {
  stop();
  delete (globalThis as any).Zone;
  document.body.innerHTML = "";

  Object.defineProperty(document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
});

describe("flush()", () => {
  it("waits for the send under way, then sends what was queued meanwhile", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));

    // The ingest holds its first reply until the test lets it go.
    const posts: string[][] = [];

    globalThis.fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        posts.push(
          JSON.parse(String(init!.body)).errors.map(
            (e: { msg: string }) => e.msg,
          ),
        );

        if (posts.length == 1) await held;

        return json({ ok: true });
      },
    ) as typeof fetch;

    start();
    client.captureError(new Error("first"));

    const one = client.flush();

    client.captureError(new Error("second"));

    let done = false;
    const two = client.flush().then(() => (done = true));

    await h.advance(100);
    expect(posts).toEqual([["first"]]);
    expect(done).toBe(false);
    release();
    await one;
    await two;
    expect(posts).toEqual([["first"], ["second"]]);
  });
});
