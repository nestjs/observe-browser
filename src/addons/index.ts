/**
 * Opt-in add-ons for the browser SDK, outside the core's size budget:
 *
 *   import { observe } from "@nestjs/observe-browser";
 *   import { clickSpans, failedRequests } from "@nestjs/observe-browser/addons";
 *
 *   observe.init({ publicKey: "pk_…", integrations: [failedRequests(), clickSpans()] });
 *
 * Each hooks the core through `init`'s hub (`ObserveHub`): requests ending,
 * clicks and key presses, errors being queued, spans of a view. None keeps
 * a copy of the core: they import its stateless helpers only.
 */
import { foldPath, matches } from "../core/util/fold";
import { maskUrls, shortUrl } from "../core/util/mask";
import type {
  HubInput,
  ObserveIntegration,
  SpanTagValue,
  WireSpan,
} from "../core/types";

export interface FailedRequestsOptions {
  /** Statuses that make an error: a status, or an inclusive range. Default `[[500, 599]]`. */
  statuses?: (number | [number, number])[];
  /** A request that got no response at all (offline, refused, blocked by CORS) too. Default `false`. */
  network?: boolean;
  /** Only requests whose URL matches one: a substring, or a RegExp. Default: every request the SDK records. */
  targets?: (string | RegExp)[];
}

/**
 * A fetch or XHR that failed becomes a handled error, class `HTTPError`,
 * named by its method, folded path and status: `GET /api/orders/:id → 500`,
 * or `→ no response`. It is grouped per endpoint and status, counted as an
 * error, and tagged `status`, `method` and `host`. No header or body is
 * read or sent. The SDK's own requests and `ignoreUrls` are never recorded.
 */
export function failedRequests(
  options: FailedRequestsOptions = {},
): ObserveIntegration {
  const statuses = options.statuses || [[500, 599]];

  return {
    name: "failedRequests",
    setup(hub) {
      hub.on("request", ({ m, u, sc, v }) => {
        const failed = sc
          ? statuses.some((s) =>
              typeof s == "number" ? s == sc : sc >= s[0] && sc <= s[1],
            )
          : options.network;

        if (failed && (!options.targets || matches(options.targets, u.href))) {
          hub.error(
            "HTTPError",
            `${m} ${foldPath(u.pathname)} → ${sc || "no response"}`,
            { status: String(sc), method: m, host: u.host },
            v,
          );
        }
      });
    },
  };
}

/** A click that took this long to handle is worth a span without requests. */
const SLOW_INPUT_MS = 50;

/**
 * A click or key press becomes a span of its view (`k: "click"`) when it
 * started requests, or took 50 ms or more to handle: named by its element,
 * as click breadcrumbs name it, from the input to the end of the last
 * request it started (within a second, in the same view), or of its
 * handling. At most 20 a view. With click breadcrumbs off, there are none.
 * Enter on a button is one interaction, a key press and the click it
 * makes: one span.
 */
export function clickSpans(): ObserveIntegration {
  return {
    name: "clickSpans",
    setup(hub) {
      const spans = new WeakMap<HubInput, WireSpan>();

      /** A click a key press made, on the same element in the same task: that key press. */
      const same = new WeakMap<HubInput, HubInput>();
      let handling: HubInput | undefined;

      const grow = (input: HubInput, end: number) => {
        input = same.get(input) || input;

        const span =
          spans.get(input) || hub.span(input.t, input.m, 0, "click", 20);

        if (span) {
          spans.set(input, span);
          span.d = Math.max(span.d, Math.round(end - input.t));
        }
      };

      hub.on("input", (input) => {
        if (handling && handling.m === input.m)
          return void same.set(input, handling);

        handling = input;

        // Heard in the capture phase, before the page's own handlers: they
        // have all run by the next task.
        setTimeout(() => {
          handling = undefined;

          const end = performance.now();

          if (end - input.t >= SLOW_INPUT_MS) grow(input, end);
        });
      });

      hub.on("request", (r) => {
        if (r.in) grow(r.in, r.e);
      });
    },
  };
}

export interface LongFramesOptions {
  /** Frames shorter than this many ms are left out. Default 100. */
  minDurationMs?: number;
}

/**
 * A long animation frame (Chromium's Long Animation Frames API) becomes a
 * span of the view it happened in (`k: "lf"`), named by its longest script
 * as `<url> <function>` - a path for this origin, origin + path for another,
 * no query - or `long frame`. At most 10 a view. Elsewhere, none.
 */
export function longFrames(
  options: LongFramesOptions = {},
): ObserveIntegration {
  const min = options.minDurationMs ?? 100;

  return {
    name: "longFrames",
    setup(hub) {
      if (
        !PerformanceObserver.supportedEntryTypes?.includes(
          "long-animation-frame",
        )
      )
        return;

      new PerformanceObserver((list) => {
        for (const frame of list.getEntries() as any[]) {
          if (frame.duration < min) continue;

          const script = [...(frame.scripts || [])].sort(
            (a, b) => b.duration - a.duration,
          )[0];

          const name = [shortUrl(script?.sourceURL), script?.sourceFunctionName]
            .filter(Boolean)
            .join(" ");

          hub.span(
            frame.startTime,
            name || "long frame",
            frame.duration,
            "lf",
            10,
          );
        }
      }).observe({ type: "long-animation-frame", buffered: true });
    },
  };
}

/** Never sent as extra data: the error itself. */
const OWN = ["name", "message", "stack", "cause"];

/**
 * Up to 10 of an error's own primitive fields - `code`, `status`, a
 * library's `retryable` - sent as `ex`: strings cut to 128 characters with
 * URLs masked, finite numbers and booleans; keys cut to 64. Opt-in, since
 * such fields can carry what the user typed. `beforeSend` sees them.
 */
export function errorData(): ObserveIntegration {
  return {
    name: "errorData",
    setup(hub) {
      hub.on("error", (value, e) => {
        if (!value || typeof value != "object") return;

        const ex: Record<string, SpanTagValue> = {};
        let n = 0;

        for (const key of Object.keys(value)) {
          if (n >= 10) break;

          const x = (value as Record<string, unknown>)[key];
          const k = key.slice(0, 64);

          if (!k || OWN.includes(key)) continue;

          if (typeof x == "string")
            ex[k] = maskUrls(x.slice(0, 128)).slice(0, 128);
          else if (
            typeof x == "boolean" ||
            (typeof x == "number" && Number.isFinite(x))
          )
            ex[k] = x;
          else continue;

          n++;
        }

        if (n) e.ex = ex;
      });
    },
  };
}

export type {
  HubEvents,
  HubInput,
  ObserveHub,
  ObserveIntegration,
} from "../core/types";
