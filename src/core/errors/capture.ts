/** An error, from wherever it was caught to the queue it is sent from. */
import { breadcrumbsFor } from "../breadcrumbs/breadcrumbs";
import { log, config } from "../context";
import { applyBeforeSend } from "../hooks/hooks";
import { emit } from "../hub/events";
import { logCap, countError, errorsThisHour, rollHour } from "../limits";
import { isRecording } from "../session/session";
import { enqueue } from "../transport/queue";
import type { WireCause, WireError } from "../types";
import { on } from "../undo";
import { matches } from "../util/fold";
import { clockOffset, now } from "../util/ids";
import { maskUrl, maskUrls, shortUrl } from "../util/mask";
import { clampRate } from "../util/numbers";
import { toIso, perfNow } from "../util/time";
import {
  currentView,
  firstView,
  handleNavigation,
  pageUrl,
  type View,
} from "../views/views";
import { addDebugIds } from "./debug-ids";
import { parseStack, withoutConstructors, type StackFrame } from "./stack";

/**
 * Errors a page records in any one hour; past it, one costs a counter check.
 * A page open all day keeps reporting, and a loop that throws cannot flood.
 */
const MAX_ERRORS = 100;

/** Distinct errors (class and message) a view counts; past it, new ones are dropped. */
const MAX_VIEW_ERROR_KEYS = 100;

/**
 * The page load's crash entry was queued, or can no longer be: one per
 * document, the first unhandled error's (bfcache restores keep the load).
 */
let crashCounted = false;
let seenErrors = new WeakSet<object>();
let lastPrimitive: unknown;
let lastPrimitiveAt = -1e9;

/**
 * An error's `cause` chain, nearest first, 3 deep: Error-like causes only,
 * as far as the first that is not one. Masked and cut to what the API takes
 * of them.
 */
function causeChain(value: any): WireCause[] {
  const out: WireCause[] = [];

  try {
    for (
      let link = value?.cause;
      out.length < 3 && link && typeof link.message == "string";
      link = link.cause
    ) {
      const cause: WireCause = {
        cls: String(link.name || "Error").slice(0, 128),
        msg: maskUrls(link.message.slice(0, 512)).slice(0, 512),
      };

      if (typeof link.stack == "string") {
        const stack = maskUrls(link.stack.slice(0, 16384));
        const frames = withoutConstructors(parseStack(stack), link).slice(
          0,
          10,
        );

        cause.st = stack.slice(0, 2048);
        if (frames.length) cause.fr = frames;
      }

      out.push(cause);
    }
  } catch {
    // A cause whose fields throw ends the chain.
  }

  return out;
}

function describeValue(value: unknown): string {
  try {
    return typeof value == "string"
      ? value
      : JSON.stringify(value) ?? String(value);
  } catch {
    return "[unserializable]";
  }
}

/**
 * An error, from wherever it was caught: deduplicated, then queued. `parsed`
 * is an error event's own class, message and frame, for one that carried no
 * error object (its message is what is deduplicated).
 */
export function recordError(
  value: unknown,
  handled: boolean,
  tags?: Record<string, unknown>,
  rejection?: boolean,
  parsed?: [string, string, StackFrame[]],
): void {
  if (!isRecording()) return;
  rollHour();

  // Past the hour's errors, an unhandled one is still read while it may be
  // the load's crash.
  if (errorsThisHour >= MAX_ERRORS && (handled || crashCounted))
    return logCap(1, `${MAX_ERRORS} errors`);

  if (isDuplicate(value)) return;

  // An error event without an error object: its own class, message and frame.
  if (parsed) {
    return queueError(
      parsed[0],
      parsed[1],
      undefined,
      parsed[2],
      handled,
      tags,
      value,
    );
  }

  const err = value as any;

  if (err && typeof err == "object" && typeof err.message == "string") {
    return queueError(
      String(err.name || "Error"),
      err.message,
      typeof err.stack == "string" ? err.stack : undefined,
      undefined,
      handled,
      tags,
      value,
    );
  }

  // Something thrown that is no error: a string, a number, a plain object.
  queueError(
    rejection ? "UnhandledRejection" : "Error",
    describeValue(value),
    undefined,
    undefined,
    handled,
    tags,
    value,
  );
}

/**
 * Whether this value was captured a moment ago: one error reaches several
 * handlers, a framework's and then window's. An object is remembered for
 * good, anything else for 100 ms.
 */
function isDuplicate(value: unknown): boolean {
  if (value && typeof value == "object") {
    if (seenErrors.has(value)) return true;
    seenErrors.add(value);

    return false;
  }

  if (value === lastPrimitive && perfNow() - lastPrimitiveAt < 100) return true;

  lastPrimitive = value;
  lastPrimitiveAt = perfNow();

  return false;
}

/**
 * Whether the application's filters leave an error out: `ignoreErrors` by
 * its message, with or without its class, and `ignoreUrls` and `allowUrls`
 * by the script of its top frame.
 */
function isIgnored(wireError: WireError, frames: StackFrame[]): boolean {
  const ignore = config.ignoreErrors;
  const top = frames[0];

  return (
    matches(ignore, `${wireError.cls}: ${wireError.msg}`) ||
    matches(ignore, wireError.msg) ||
    (!!top &&
      (matches(config.ignoreUrls, top.u) ||
        (!!config.allowUrls && !matches(config.allowUrls, top.u))))
  );
}

/**
 * The load's first unhandled error makes it a crashed load, counted before
 * errorSampleRate and beforeSend, which neither hide one: the entry is only
 * the load's id and start. It is sent with its load's view, so not when
 * viewSampleRate left that out; nor for a document loaded by back/forward
 * (no bfcache), whose view (`back`) is no load the API counts: it cannot
 * tell one from a bfcache restore.
 */
function countCrash(): void {
  crashCounted = true;

  if (firstView.nav != "back" && !firstView.sampledOut) {
    enqueue("crashes", {
      lid: firstView.id,
      at: toIso(firstView.startedAt + clockOffset()),
    });
  }
}

/**
 * Counts an error against its view and the hour, and says whether it is
 * still under their caps: a view keeps so many distinct errors (class and
 * message) and five of each - one open for hours still keeps a bounded
 * count - and a page so many an hour.
 */
function underCaps(view: View, wireError: WireError): boolean {
  const errorKey = wireError.cls + wireError.msg;
  const counts = view.errorCounts;

  if (
    typeof counts[errorKey] != "number" &&
    (view.errorKinds = (view.errorKinds || 0) + 1) > MAX_VIEW_ERROR_KEYS
  ) {
    return false;
  }

  counts[errorKey] = (counts[errorKey] || 0) + 1;

  return counts[errorKey] <= 5 && countError() <= MAX_ERRORS;
}

/**
 * What an error carries beyond its class, message and stack: its tags, the
 * page and where the visitor came from, its causes, and the debug ids of
 * every frame's script.
 */
function addContext(
  wireError: WireError,
  frames: StackFrame[],
  tags: Record<string, unknown> | undefined,
  value: unknown,
): void {
  if (tags) {
    // Ten at most, keys cut to 64 characters, values as strings cut to 128.
    const wireTags: Record<string, string> = {};

    for (const [tag, tagValue] of Object.entries(tags).slice(0, 10)) {
      wireTags[tag.slice(0, 64)] = String(tagValue).slice(0, 128);
    }

    wireError.tg = wireTags;
  }

  wireError.url = pageUrl();

  const referrer = shortUrl(document.referrer);

  if (referrer) wireError.ref = referrer;

  const causes = causeChain(value);

  if (causes.length) wireError.cz = causes;

  addDebugIds([...frames, ...causes.flatMap((cause) => cause.fr || [])]);
}

export function queueError(
  cls: string,
  msg: string,
  stack: string | undefined,
  frames: StackFrame[] | undefined,
  handled: boolean,
  tags?: Record<string, unknown>,
  value?: unknown,
  // The view of the URL it was thrown on: see setRoute.
  view = (handleNavigation("back", true), currentView),
): void {
  const wireError: WireError = {
    vid: view.id,
    cls: cls.slice(0, 128),
    msg: maskUrls(msg.slice(0, 1024)),
    h: handled,
    at: toIso(now()),
    rt: view.rt,
  };

  if (stack) wireError.st = maskUrls(stack.slice(0, 16384));

  const stackFrames = frames
    ? frames.map((frame) => ({ ...frame, u: maskUrl(frame.u) }))
    : withoutConstructors(parseStack(wireError.st), value);

  if (stackFrames.length) wireError.fr = stackFrames;
  if (isIgnored(wireError, stackFrames)) return log("ignored", wireError);

  // What the filters keep is an error, and the first unhandled one a crash.
  if (!handled && !crashCounted) countCrash();

  rollHour();
  if (errorsThisHour >= MAX_ERRORS) return logCap(1, `${MAX_ERRORS} errors`);
  if (Math.random() >= clampRate(config.errorSampleRate)) return;
  if (!underCaps(view, wireError)) return;

  addContext(wireError, stackFrames, tags, value);
  emit("error", value, wireError);

  // Before beforeSend, which sees (and may scrub) these and the trail too.
  const trail = breadcrumbsFor(value);

  if (trail.length) wireError.bc = trail;

  const kept = applyBeforeSend("error", wireError);

  if (!kept) return log("dropped", wireError);
  enqueue("errors", kept);

  // The view goes out when it closes, its errors on the next flush: the
  // count tells the API how many a beacon without them stands for.
  view.ec = (view.ec || 0) + 1;
  log("error", wireError);
}

function onErrorEvent(event: ErrorEvent): void {
  if (event.error != null) return recordError(event.error, false);

  const message = String(event.message || "");

  // A cross-origin script's error, with nothing in it to act on.
  if (!event.filename && /^Script error\.?$/.test(message)) return;

  const parsed = /^(?:Uncaught )?(?:(\w+): )?([\s\S]*)$/.exec(message)!;

  // Deduplicated and sampled as any error is.
  recordError(message, false, undefined, false, [
    parsed[1] || "Error",
    parsed[2],
    event.filename
      ? [{ fn: "?", u: event.filename, l: event.lineno, c: event.colno }]
      : [],
  ]);
}

/** Errors nothing caught, and promises nothing handled. */
export function instrumentErrors(): void {
  on(window, "error", onErrorEvent);

  on(window, "unhandledrejection", (event: PromiseRejectionEvent) =>
    recordError(event.reason, false, undefined, true),
  );
}

/** The load's view is gone: a crash entry would have no load to count against. */
export function forgetLoad(): void {
  crashCounted = true;
}

export function resetErrors(): void {
  crashCounted = false;
  seenErrors = new WeakSet();
  lastPrimitiveAt = -1e9;
}
