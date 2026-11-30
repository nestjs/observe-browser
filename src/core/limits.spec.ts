import { client } from "./client";
import { createHarness, start, stop, type Harness } from "./../../test/harness";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

const HOUR = 3_600_000;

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

describe("the hour's caps", () => {
  it("records 100 errors an hour, says so once under debug, and records again in the next", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    start({ debug: true });

    const burst = (label: string) => {
      for (let i = 0; i < 120; i++)
        client.captureError(new Error(`${label} ${i}`));
    };

    burst("first");
    await h.advance(6_000);
    expect(h.errors()).toHaveLength(100);

    const capLines = () =>
      debug.mock.calls.filter(([, line]) =>
        /errors this hour/.test(String(line)),
      );

    expect(capLines()).toEqual([
      [
        "[observe]",
        "100 errors this hour: no more are recorded until it has passed",
      ],
    ]);

    await h.advance(HOUR);
    history.pushState(null, "", "/later");
    burst("second");
    await h.advance(6_000);
    expect(h.errors()).toHaveLength(200);
    expect(h.errors()[100].msg).toBe("second 0");
    expect(capLines()).toHaveLength(2);
  });

  it("records 1,000 custom spans an hour, and again in the next", async () => {
    start();

    const burst = (views: number) => {
      for (let v = 0; v < views; v++) {
        history.pushState(null, "", `/v/${v}`);
        for (let i = 0; i < 100; i++) client.startSpan("job").end();
      }
    };

    burst(12);
    for (let i = 0; i < 30; i++) await client.flush();
    expect(h.spans()).toHaveLength(1000);
    await h.advance(HOUR);
    burst(1);
    for (let i = 0; i < 5; i++) await client.flush();
    expect(h.spans()).toHaveLength(1100);
  });

  it("counts at most 100 distinct errors a view, however long it stays open", async () => {
    start();

    for (let hourNo = 0; hourNo < 3; hourNo++) {
      for (let i = 0; i < 60; i++)
        client.captureError(new Error(`hour ${hourNo} error ${i}`));

      await h.advance(HOUR);
    }

    // 60 + 40 of the second hour's: the view's 100. The third hour's are new ones too.
    expect(h.errors()).toHaveLength(100);
  });
});
