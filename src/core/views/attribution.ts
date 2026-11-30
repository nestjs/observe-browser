import type { MetricWithAttribution } from "web-vitals/attribution";
import { maskUrls, shortUrl } from "../util/mask";
import type { WireAttribution } from "../types";

const round = Math.round;

const cut = (s: string | undefined, n = 200): string | undefined =>
  s?.slice(0, n) || undefined;

/**
 * The wire's short form of what web-vitals' attribution build says
 * about INP, LCP or CLS; nothing for FCP and TTFB, or a CLS with no shift.
 *
 * - INP: the target, the interaction type, its three phases, and the
 *   longest Long Animation Frame script by the time it overlapped the
 *   interaction (Chromium only). A script's invoker is a URL when it ran as
 *   a whole script - that is `u` already - and can carry an element's `src`
 *   (`IMG[src=…].onload`), so its URLs are masked.
 * - LCP: the element, the image or video it loaded, and the four phases.
 * - CLS: the largest shift's element.
 */
export function attributionOf(
  metric: MetricWithAttribution,
): WireAttribution[keyof WireAttribution] | undefined {
  const a: any = metric.attribution;

  if (!a) return;

  if (metric.name == "INP") {
    const s = a.longestScript;
    const e = s?.entry;

    return {
      el: cut(a.interactionTarget),
      it: a.interactionType,
      id: round(a.inputDelay),
      pd: round(a.processingDuration),
      pr: round(a.presentationDelay),
      sc: s && {
        u: shortUrl(e.sourceURL),
        f: cut(
          maskUrls(
            e.sourceFunctionName ||
              (/^https?:/.test(e.invoker) ? "" : e.invoker || ""),
          ),
          128,
        ),
        d: round(s.intersectingDuration),
      },
    };
  }

  if (metric.name == "LCP") {
    return {
      el: cut(a.target),
      u: shortUrl(a.url),
      ttfb: round(a.timeToFirstByte),
      rld: round(a.resourceLoadDelay),
      rlt: round(a.resourceLoadDuration),
      erd: round(a.elementRenderDelay),
    };
  }

  if (metric.name == "CLS" && a.largestShiftTarget)
    return { el: cut(a.largestShiftTarget)! };
}
