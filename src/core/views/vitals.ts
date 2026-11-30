// The attribution build, whether or not `attribution` is on. Choosing at
// runtime would ship both builds to the app, or load one late - its hide
// listener then registered after the SDK's, which has to run second. It
// wraps the plain build: the values are the same either way.
import {
  onCLS,
  onFCP,
  onINP,
  onLCP,
  onTTFB,
  type AttributionReportOpts,
  type MetricWithAttribution,
} from "web-vitals/attribution";
import { config } from "../context";
import { on } from "../undo";
import { describeElement } from "../util/element";
import { round } from "../util/numbers";
import { attributionOf } from "./attribution";
import { documentView, viewAt, views } from "./views";

/** web-vitals is subscribed to once a page: it has no way to unsubscribe. */
let subscribed = false;

/**
 * Web Vitals, each on the view it measures. LCP, FCP and TTFB belong to the
 * document load (or a bfcache restore, or a soft navigation the browser
 * reports itself); INP and CLS to the view their entries happened in, so a
 * slow click on the second route is not blamed on the first. A view keeps
 * its highest INP and CLS, and the attribution of the report that set it.
 */
function recordVital(metric: MetricWithAttribution): void {
  try {
    const name = metric.name.toLowerCase() as "lcp" | "inp" | "cls";
    const entry = metric.entries[0];
    const type = metric.navigationType;
    const start = metric.navigationStartTime ?? 0;
    const perView = name == "inp" || name == "cls";

    const view =
      perView && entry
        ? viewAt(entry.startTime)
        : type == "soft-navigation" || type == "back-forward-cache"
          ? views.find((view) => view.start >= start - 1)
          : documentView;

    if (!view || view.done) return;

    const value =
      name == "cls" ? round(metric.value * 1e4) / 1e4 : round(metric.value);

    if (perView && value < (view.vit[name] ?? 0)) return;
    view.vit[name] = value;

    const part = config.attribution !== false && attributionOf(metric);

    if (part) (view.va ||= {})[name] = part as any;
  } catch {
    // A metric this cannot read is not worth breaking the page for.
  }
}

/** Subscribes to Web Vitals, once a page. */
export function instrumentVitals(): void {
  if (config.attribution !== false) {
    // Chrome leaves a pointer interaction's event timing without a target -
    // and INP attribution without an element - on a page that listens for
    // no pointer events at all (React's root listeners hide this). A
    // passive no-op is enough for it to name the element.
    on(document, "pointerdown", () => {}, { capture: true, passive: true });
  }

  // Registered before the listeners below: web-vitals reports the final
  // INP and CLS from its own visibilitychange listener, which has to run
  // before the views are serialised.
  const vitalOptions: AttributionReportOpts = {
    reportAllChanges: true,
    reportSoftNavs: true,
    // Targets named as click breadcrumbs name elements; web-vitals' own
    // selector for what this cannot name (a text node that shifted).
    generateTarget: (node) => describeElement(node) || undefined,
  };

  // Once a page: web-vitals has no way to unsubscribe, so after `close()` its
  // reports find no view and are dropped, and a later `init` hears them again.
  if (!subscribed) {
    subscribed = true;

    for (const subscribe of [onLCP, onFCP, onTTFB, onINP, onCLS]) {
      try {
        subscribe(recordVital, vitalOptions);
      } catch {
        // A browser without the APIs a metric needs simply lacks that metric.
      }
    }
  }
}

/** The tests replace web-vitals between runs: the next `init` subscribes again. */
export function forgetVitals(): void {
  subscribed = false;
}
