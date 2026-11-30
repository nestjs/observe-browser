/** OpenTelemetry on the same page, as far as the SDK reads it. */
import { config } from "../context";

/** Where every copy of `@opentelemetry/api` 1.x keeps its registered globals. */
const OTEL_API = Symbol.for("opentelemetry.js.api.1");

/** The context key `trace.getActiveSpan()` reads. */
const OTEL_SPAN = Symbol.for("OpenTelemetry Context Key SPAN");

function otelApi(): any {
  return (globalThis as any)[OTEL_API];
}

/** The trace id of the OpenTelemetry span active right now, if any. */
export function otelTraceId(): string | undefined {
  if (config.openTelemetry === "off") return;

  try {
    const id = otelApi()
      ?.context?.active()
      ?.getValue(OTEL_SPAN)
      ?.spanContext?.()?.traceId;

    if (/^(?!0{32})[0-9a-f]{32}$/.test(id)) return id;
  } catch {
    // An SDK this cannot read is treated as absent.
  }
}

/** Whether an OpenTelemetry propagator that writes `traceparent` is registered. */
export function otelPropagates(): boolean {
  try {
    return !!otelApi()?.propagation?.fields?.().includes("traceparent");
  } catch {
    return false;
  }
}
