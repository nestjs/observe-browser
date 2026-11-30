import { log, config, started } from "../context";
import { runHook } from "../hooks/hooks";
import { named, SPAN } from "../hooks/readable";
import { logCap, countSpan, rollHour, HOUR, spansThisHour } from "../limits";
import { isRecording } from "../session/session";
import { enqueue, dropEpoch } from "../transport/queue";
import type {
  ObserveSpan,
  SpanOptions,
  SpanTagValue,
  WireCustomSpan,
} from "../types";
import { matches } from "../util/fold";
import { now, spanId } from "../util/ids";
import { round } from "../util/numbers";
import { toIso, perfNow } from "../util/time";
import { currentView, handleNavigation, type View } from "../views/views";

/** Custom spans kept per view, and per page in any one hour. */
const MAX_VIEW_SPANS = 100;
const MAX_PAGE_SPANS = 1000;
const MAX_TAGS = 10;

type Tags = Map<string, SpanTagValue>;

/** How a span failed: the error's class, 0 when it is not an error, nothing when it did not fail. */
type Failure = string | 0 | undefined;

/** The class of what failed a span, when it is an error. */
function errorClassName(error: any): string | undefined {
  try {
    if (error && typeof error == "object" && typeof error.message == "string")
      return String(error.name || "Error").slice(0, 128);
  } catch {}
}

/**
 * A tag's value as it is sent: a string cut to 128 characters, a boolean or
 * a finite number. Nothing for any other value: the tag is not set.
 */
function tagValue(value: unknown): SpanTagValue | undefined {
  if (typeof value == "string") return value.slice(0, 128);

  if (
    typeof value == "boolean" ||
    (typeof value == "number" && isFinite(value))
  ) {
    return value;
  }
}

/**
 * Whether a span that has just ended is recorded: started in a view that is
 * sent, with nothing dropped since (consent refused, a lower rate, a
 * revoked key), in a session that is recorded, under its view's cap, named,
 * shorter than an hour and not ignored.
 */
function isRecorded(
  view: View | undefined,
  since: number,
  name: string,
  startOffset: number,
  duration: number,
): view is View {
  return (
    !!view &&
    since == dropEpoch &&
    isRecording() &&
    !view.sampledOut &&
    (view.spanCount || 0) < MAX_VIEW_SPANS &&
    !!name &&
    startOffset < HOUR &&
    duration < HOUR &&
    !matches(config.ignoreSpans, name)
  );
}

/** What a span carries beyond its timing: its parent, its operation, how it failed and its tags. */
function addDetails(
  wireSpan: WireCustomSpan,
  options: SpanOptions | undefined,
  failed: Failure,
  tags: Tags,
): void {
  const parentId = options?.parent?.id;
  const operation = options?.op && String(options.op).slice(0, 64);

  if (parentId) wireSpan.pa = parentId;
  if (operation) wireSpan.op = operation;

  if (failed != null) {
    wireSpan.f = 1;
    if (failed) wireSpan.fc = failed;
  }

  if (tags.size) wireSpan.tg = Object.fromEntries(tags);
}

/**
 * `beforeSendSpan`'s verdict on a span: the span itself with no hook; with
 * one, what it returned - shown to it by its readable names, as
 * `beforeSend`'s events are - or nothing when it dropped it.
 */
function applyBeforeSendSpan(
  wireSpan: WireCustomSpan,
): WireCustomSpan | null | undefined {
  return config.beforeSendSpan
    ? named(runHook(config.beforeSendSpan, named(wireSpan, SPAN)), SPAN, true)
    : wireSpan;
}

/**
 * A custom span: its id minted as it starts, so children can name it; sent
 * once ended, apart from its view, which may have gone out already - so it
 * keeps the view's id and route from its start, and its own start time.
 */
export function startSpan(name: string, options?: SpanOptions): ObserveSpan {
  // The view of the URL it starts on: see setRoute.
  const view = (started && handleNavigation("back", true), currentView);
  const startTime = perfNow();
  const at = toIso(now());
  const route = view?.rt;

  // Dropped (consent refused, a lower rate, a revoked key) after it started: kept out of the queue.
  const since = dropEpoch;
  const tags: Tags = new Map();
  let failed: Failure;
  let ended = false;

  const span: ObserveSpan = {
    id: spanId(),

    setTag(key, value) {
      const tagKey = String(key).slice(0, 64);
      const kept = tagValue(value);

      if (
        tagKey &&
        kept !== undefined &&
        (tags.has(tagKey) || tags.size < MAX_TAGS)
      ) {
        tags.set(tagKey, kept);
      }

      return span;
    },

    addTags(list) {
      for (const key in list) span.setTag(key, list[key]);
      return span;
    },

    fail(error) {
      failed = errorClassName(error) || failed || 0;
      return span;
    },

    end() {
      if (ended) return;
      ended = true;

      const spanName = String(name).slice(0, 200);
      const startOffset = round(startTime - view?.start);
      const duration = round(perfNow() - startTime);

      if (!isRecorded(view, since, spanName, startOffset, duration)) return;

      rollHour();

      if (spansThisHour >= MAX_PAGE_SPANS)
        return logCap(2, `${MAX_PAGE_SPANS} custom spans`);

      const wireSpan: WireCustomSpan = {
        vid: view.id,
        s: span.id,
        n: spanName,
        at,
        rt: route!,
        so: startOffset,
        d: duration,
      };

      addDetails(wireSpan, options, failed, tags);

      const kept = applyBeforeSendSpan(wireSpan);

      if (kept && typeof kept == "object") {
        view.spanCount = (view.spanCount || 0) + 1;
        countSpan();
        enqueue("spans", kept);
        log("span", kept);
      }
    },
  };

  if (options?.tags) span.addTags(options.tags);

  return span;
}
