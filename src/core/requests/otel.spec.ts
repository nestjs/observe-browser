/**
 * OpenTelemetry interop against the real `@opentelemetry/api`, a registered
 * `WebTracerProvider` (StackContextManager + W3C propagator) and the real
 * fetch instrumentation - not a hand-built global.
 */
import { context, propagation, trace } from "@opentelemetry/api";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { FetchInstrumentation } from "@opentelemetry/instrumentation-fetch";
import { XMLHttpRequestInstrumentation } from "@opentelemetry/instrumentation-xml-http-request";
import { RandomIdGenerator } from "@opentelemetry/sdk-trace-base";
import { WebTracerProvider } from "@opentelemetry/sdk-trace-web";
import { client } from "../client";
import { isUuidv7Hex } from "../util/ids";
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
let provider: WebTracerProvider;
let unregister: (() => void) | undefined;

const random = new RandomIdGenerator();

/**
 * OpenTelemetry's own random ids, less the one in 64 that happens to have
 * the shape of a UUIDv7 (a 7 and a variant nibble in the right places): the
 * SDK marks such a trace as one the agent adopts, which is right, and a test
 * that expects no marker would fail on it now and then.
 */
const neverUuidv7 = {
  generateTraceId(): string {
    let id = random.generateTraceId();

    while (isUuidv7Hex(id)) id = random.generateTraceId();

    return id;
  },
  generateSpanId: (): string => random.generateSpanId(),
};

/** A trace id with the shape of a UUIDv7, as one random id in 64 has. */
const UUIDV7_SHAPED = "0192f3a1b2c37def8a1b2c3d4e5f6071";

function register(idGenerator = neverUuidv7): void {
  provider = new WebTracerProvider({ idGenerator });
  provider.register();
}

beforeEach(() => {
  h = createHarness();
  register();
});

afterEach(async () => {
  unregister?.();
  unregister = undefined;
  stop();
  await provider.shutdown();
  trace.disable();
  context.disable();
  propagation.disable();
});

const traceIdOf = (header: string | null) => header?.split("-")[1];

it("starts the view in the trace of an active OpenTelemetry span", async () => {
  const tracer = trace.getTracer("test");
  let otelTraceId = "";

  tracer.startActiveSpan("document", (span) => {
    otelTraceId = span.spanContext().traceId;
    start();
    span.end();
  });

  expect(client.currentTraceId()).toBe(otelTraceId);
  await fetch("/api/orders/1");

  const header = h.calls[0].headers.get("traceparent");

  expect(traceIdOf(header)).toBe(otelTraceId);

  // An OpenTelemetry id that is no UUIDv7: no marker, the agent joins it
  // only in its openTelemetry mode.
  expect(isUuidv7Hex(otelTraceId)).toBe(false);
  expect(h.calls[0].headers.get("tracestate")).toBeNull();
  h.hide();
  expect(h.views()[0].id).toBe(otelTraceId);
  expect(h.views()[0].t![0].tr).toBeUndefined();
});

it("marks an OpenTelemetry trace whose id has the shape of a UUIDv7, as the agent adopts those", async () => {
  await provider.shutdown();
  trace.disable();
  context.disable();
  propagation.disable();

  register({
    generateTraceId: () => UUIDV7_SHAPED,
    generateSpanId: () => random.generateSpanId(),
  });

  trace.getTracer("test").startActiveSpan("document", (span) => {
    start();
    span.end();
  });

  expect(isUuidv7Hex(UUIDV7_SHAPED)).toBe(true);
  expect(client.currentTraceId()).toBe(UUIDV7_SHAPED);
  await fetch("/api/orders/1");

  expect(traceIdOf(h.calls[0].headers.get("traceparent"))).toBe(UUIDV7_SHAPED);
  expect(h.calls[0].headers.get("tracestate")).toBe("observe=b1");
});

it("mints its own id with openTelemetry: 'off'", () => {
  trace.getTracer("test").startActiveSpan("document", (span) => {
    start({ openTelemetry: "off" });
    expect(client.currentTraceId()).not.toBe(span.spanContext().traceId);
    expect(client.currentTraceId()).toMatch(/^[0-9a-f-]{36}$/);
    span.end();
  });
});

it("keeps the traceparent of OpenTelemetry's fetch instrumentation when it wraps the SDK", async () => {
  start();

  const instrumentation = new FetchInstrumentation();

  unregister = registerInstrumentations({
    instrumentations: [instrumentation],
  });

  await fetch("/api/orders/2");

  const header = h.calls[0].headers.get("traceparent")!;

  expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

  const viewHex = client.currentTraceId()!.replace(/-/g, "");

  expect(traceIdOf(header)).not.toBe(viewHex);
  h.hide();

  expect(h.views()[0].t![0]).toMatchObject({
    tr: traceIdOf(header),
    s: header.split("-")[2],
    p: 1,
  });
});

it("records the traceparent OpenTelemetry's fetch instrumentation wrote when the SDK wraps it", async () => {
  const instrumentation = new FetchInstrumentation();

  unregister = registerInstrumentations({
    instrumentations: [instrumentation],
  });

  start();
  await fetch("/api/orders/3");

  const header = h.calls[0].headers.get("traceparent")!;

  h.hide();

  const span = h.views()[0].t![0];

  // OpenTelemetry, inside, replaced the headers this SDK passed it; the span
  // is recorded under what actually went out, read back after the call.
  expect(traceIdOf(header)).not.toBe(h.views()[0].id.replace(/-/g, ""));

  expect(span).toMatchObject({
    s: header.split("-")[2],
    tr: traceIdOf(header),
    p: 1,
  });
});

it("leaves XHR propagation to a registered OpenTelemetry propagator", () => {
  const proto = XMLHttpRequest.prototype;
  const headers: Record<string, string> = {};

  vi.spyOn(proto, "open").mockImplementation(() => {});

  vi.spyOn(proto, "setRequestHeader").mockImplementation(
    (k: string, v: string) => {
      headers[k] = v;
    },
  );

  vi.spyOn(proto, "send").mockImplementation(() => {});
  start();

  const xhr = new XMLHttpRequest();

  xhr.open("GET", "/api/x");
  xhr.send();
  expect(headers).toEqual({});
});

describe("with OpenTelemetry's XHR instrumentation", () => {
  let sets: [string, string][];

  beforeEach(() => {
    sets = [];

    const proto = XMLHttpRequest.prototype;

    vi.spyOn(proto, "open").mockImplementation(() => {});

    vi.spyOn(proto, "setRequestHeader").mockImplementation(
      (k: string, v: string) => {
        sets.push([k.toLowerCase(), v]);
      },
    );

    vi.spyOn(proto, "send").mockImplementation(function (this: XMLHttpRequest) {
      setTimeout(() => {
        Object.defineProperty(this, "status", {
          value: 200,
          configurable: true,
        });

        Object.defineProperty(this, "readyState", {
          value: 4,
          configurable: true,
        });

        this.dispatchEvent(new Event("readystatechange"));
        this.dispatchEvent(new Event("loadend"));
      });
    });
  });

  it.each(["before", "after"])(
    "sends one traceparent, OpenTelemetry's, when it patches %s the SDK",
    async (order) => {
      const register = () => {
        unregister = registerInstrumentations({
          instrumentations: [new XMLHttpRequestInstrumentation()],
        });
      };

      if (order === "before") register();
      start();
      if (order === "after") register();

      const xhr = new XMLHttpRequest();

      xhr.open("GET", "/api/orders/4");
      xhr.send();
      await h.advance(10);

      const traceparents = sets.filter(([k]) => k === "traceparent");

      expect(traceparents).toHaveLength(1);
      h.hide();

      const header = traceparents[0][1];

      expect(traceIdOf(header)).not.toBe(
        client.currentTraceId()!.replace(/-/g, ""),
      );

      expect(h.views()[0].t![0]).toMatchObject({
        tr: traceIdOf(header),
        s: header.split("-")[2],
        p: 1,
      });
    },
  );
});
