import { client } from "./core/client";
import type { Observe } from "./core/types";

// The options, the API, and what the hooks are handed. The wire format's own
// types stay inside the package: the add-ons' hub is exported from ./addons.
export type {
  AssetOptions,
  Breadcrumb,
  BreadcrumbLevel,
  BreadcrumbOptions,
  CaptureErrorOptions,
  Observe,
  ObserveAssetData,
  ObserveAttributionData,
  ObserveBreadcrumbData,
  ObserveCauseData,
  ObserveErrorData,
  ObserveEvent,
  ObserveFrameData,
  ObserveIntegration,
  ObserveNavigation,
  ObserveOptions,
  ObserveRequestData,
  ObserveSpan,
  ObserveSpanData,
  ObserveViewData,
  SpanOptions,
  SpanTagValue,
} from "./core/types";

const KEY = Symbol.for("nestjs.observe.browser");

/**
 * NestJS Observe in the browser.
 *
 * One instance per page, whichever copy of the package loaded first: an
 * app that ends up with both the ESM and the CJS build (or two bundles)
 * still has one `observe`, so `init()` in one place and `setRoute()` from an
 * adapter in another reach the same state.
 */
export const observe: Observe =
  (globalThis as any)[KEY] || ((globalThis as any)[KEY] = client);
