import { config, ingestBase } from "../context";
import type { WireAsset } from "../types";
import { onTeardown } from "../undo";
import { matches } from "../util/fold";
import { shortUrl } from "../util/mask";
import { atMost, round } from "../util/numbers";
import { assetKind, pickAssets } from "./assets";
import { firstView, viewAt } from "./views";

/** Assets sent per view at most, and how long one must take to be a candidate. */
export let maxAssets = 20;
let minAssetDuration = 50;

/**
 * A finished resource, filed under the view it started in: the document
 * load's view takes what started before its load event ended, any later
 * view what started while it ran. Requests are spans already (fetch, XHR,
 * beacon), and the SDK's own and non-http(s) URLs are left out. A view
 * keeps every render-blocking candidate and those of `minAssetDuration` ms or more,
 * pruned to the best `maxAssets` as they pile up.
 */
function recordAsset(
  entry: PerformanceResourceTiming & { renderBlockingStatus?: string },
): void {
  const view = viewAt(entry.startTime);
  const name = entry.name;
  const duration = round(entry.responseEnd - entry.startTime);
  const renderBlocking = entry.renderBlockingStatus == "blocking";

  if (
    !view ||
    view.done ||
    (view == firstView && view.ld != null && entry.startTime >= view.ld) ||
    /^(fetch|xmlhttprequest|beacon)$/.test(entry.initiatorType) ||
    !/^https?:/.test(name) ||
    name.startsWith(ingestBase) ||
    matches(config.ignoreUrls, name) ||
    duration < 0 ||
    (!renderBlocking && duration < minAssetDuration)
  ) {
    return;
  }

  const item: WireAsset = {
    n: shortUrl(name)!,
    k: assetKind(new URL(name).pathname, entry.initiatorType, renderBlocking),
    so: round(entry.startTime - view.start),
    d: duration,
  };

  if (entry.transferSize) item.sz = entry.transferSize;
  if (renderBlocking) item.rb = 1;
  if (view.a.push(item) > 100) view.a = pickAssets(view.a, maxAssets);
}

/** `init`: how many assets a view sends, and from what duration. */
export function configureAssets(): void {
  const assetOptions = config.assets || {};

  maxAssets = atMost(assetOptions.max, 20);
  minAssetDuration = assetOptions.minDurationMs ?? 50;
}

/** Watches the page's resources as they finish loading. */
export function observeAssets(): void {
  if (config.assets !== false && typeof PerformanceObserver == "function") {
    try {
      const observer = new PerformanceObserver((list) => {
        try {
          for (const entry of list.getEntries())
            recordAsset(entry as PerformanceResourceTiming);
        } catch {
          // Never an error in the page's name.
        }
      });

      observer.observe({ type: "resource", buffered: true });
      onTeardown(() => observer.disconnect());
    } catch {
      // No Resource Timing here: no assets.
    }
  }
}
