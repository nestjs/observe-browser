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

describe("what started a request", () => {
  beforeEach(() => {
    document.body.innerHTML = '<button id="pay">Pay</button><input id="q">';
  });

  it("names the click that started a call, a second at most before it", async () => {
    start();
    document.querySelector("button")!.click();
    await fetch("/api/orders", { method: "POST" });
    await h.advance(1001);
    await fetch("/api/later");
    h.hide();

    expect(h.views()[0].t!.map((span) => [span.n, span.ui])).toEqual([
      ["POST /api/orders", "button#pay"],
      ["GET /api/later", undefined],
    ]);
  });

  it("names the key press that started one, as a search as you type", async () => {
    start();

    document
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));

    await h.advance(300);
    await fetch("/api/search?q=a");
    h.hide();
    expect(h.views()[0].t![0].ui).toBe("input#q");
  });

  it("credits a link's click with nothing the next view loads", async () => {
    start();
    document.querySelector("button")!.click();
    history.pushState(null, "", "/orders/8812");
    await fetch("/api/orders/8812");
    h.hide();

    const spans = h.views().flatMap((view) => view.t ?? []);

    expect(spans.map((span) => [span.n, span.ui])).toEqual([
      ["GET /api/orders/:id", undefined],
    ]);
  });

  it("records none with click breadcrumbs off", async () => {
    start({ breadcrumbs: { clicks: false } });
    document.querySelector("button")!.click();
    await fetch("/api/orders", { method: "POST" });
    h.hide();
    expect(h.views()[0].t![0].ui).toBeUndefined();
  });
});
