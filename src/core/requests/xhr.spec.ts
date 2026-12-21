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

describe("XHR", () => {
  let sent: { headers: Record<string, string>; xhr: XMLHttpRequest }[];

  beforeEach(() => {
    sent = [];

    const proto = XMLHttpRequest.prototype;

    vi.spyOn(proto, "open").mockImplementation(function (this: any) {
      this.__headers = {};
    });

    vi.spyOn(proto, "setRequestHeader").mockImplementation(function (
      this: any,
      k: string,
      v: string,
    ) {
      this.__headers[k.toLowerCase()] = this.__headers[k.toLowerCase()]
        ? `${this.__headers[k.toLowerCase()]}, ${v}`
        : v;
    });

    vi.spyOn(proto, "send").mockImplementation(function (this: any) {
      sent.push({ headers: this.__headers, xhr: this });

      setTimeout(() => {
        // As a browser finishes one: DONE, then load and loadend.
        Object.defineProperty(this, "status", {
          value: 201,
          configurable: true,
        });

        Object.defineProperty(this, "readyState", {
          value: 4,
          configurable: true,
        });

        this.dispatchEvent(new Event("readystatechange"));
        this.dispatchEvent(new Event("loadend"));
      }, 30);
    });
  });

  it("propagates and records XHR spans", async () => {
    start();

    const xhr = new XMLHttpRequest();

    xhr.open("put", "/api/orders/7");
    xhr.setRequestHeader("x-app", "1");
    xhr.send();
    await h.advance(30);

    expect(sent[0].headers.traceparent).toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );

    expect(sent[0].headers.tracestate).toBe("observe=b1");
    h.hide();

    expect(h.views()[0].t![0]).toMatchObject({
      n: "PUT /api/orders/:id",
      m: "PUT",
      sc: 201,
      d: 30,
      p: 1,
    });
  });

  it("names a relative URL as the browser resolves it, against the page's <base>", async () => {
    // Angular's HttpClient sends through XHR unless told to use fetch.
    const base = document.createElement("base");

    base.href = "/";
    document.head.prepend(base);

    try {
      history.replaceState(null, "", "/detail/12");
      start();

      const xhr = new XMLHttpRequest();

      xhr.open("GET", "api/heroes/12");
      xhr.send();
      await h.advance(30);
      h.hide();
    } finally {
      base.remove();
    }

    expect(h.views()[0].t![0]).toMatchObject({ n: "GET /api/heroes/:id" });
  });

  it("keeps a traceparent the page set itself", async () => {
    start();

    const xhr = new XMLHttpRequest();

    xhr.open("GET", "/api/x");

    xhr.setRequestHeader(
      "traceparent",
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    );

    xhr.send();
    await h.advance(30);

    expect(sent[0].headers.traceparent).toBe(
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    );

    expect(sent[0].headers.tracestate).toBeUndefined();
    h.hide();

    expect(h.views()[0].t![0]).toMatchObject({
      tr: "4bf92f3577b34da6a3ce929d0e0e4736",
      s: "00f067aa0ba902b7",
    });
  });

  it("records each request of a reused instance once", async () => {
    start();

    const xhr = new XMLHttpRequest();

    for (const id of [1, 2, 3]) {
      xhr.open("GET", `/api/orders/${id}`);
      xhr.send();
      await h.advance(30);
    }

    h.hide();

    expect(h.views()[0].t!.map((s) => [s.n, s.sc])).toEqual([
      ["GET /api/orders/:id", 201],
      ["GET /api/orders/:id", 201],
      ["GET /api/orders/:id", 201],
    ]);
  });

  it("ends a request whose instance is opened again before it finished, as aborted", async () => {
    start();

    const xhr = new XMLHttpRequest();

    xhr.open("GET", "/api/first");
    xhr.send();
    xhr.open("GET", "/api/second");
    xhr.send();
    await h.advance(30);
    h.hide();

    expect(h.views()[0].t!.map((s) => [s.n, s.sc])).toEqual([
      ["GET /api/first", 0],
      ["GET /api/second", 201],
    ]);
  });

  it("adds no headers to a cross-origin non-target", async () => {
    start();

    const xhr = new XMLHttpRequest();

    xhr.open("GET", "https://elsewhere.example/x");
    xhr.send();
    expect(sent[0].headers).toEqual({});
  });
});
