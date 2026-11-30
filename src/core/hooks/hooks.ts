/** The application's own hooks: `beforeSend`, `beforeSendSpan`, `beforeBreadcrumb`. */
import { config } from "../context";
import type { ObserveEvent, WireError, WireView } from "../types";
import { ERROR, named, VIEW } from "./readable";

/** Inside a hook: what it sets off passes no hook, and nothing is sent from there. */
export let insideHook = false;

/**
 * A hook's verdict on `x`: what it returns, `x` with no hook, nothing when
 * it throws. What a hook itself sets off (an error it captures, a request it
 * makes) passes no hook: it is dropped.
 */
export function runHook<T>(
  hook: ((x: T) => T | null | undefined) | undefined,
  x: T,
): T | null | undefined {
  if (!hook) return x;
  if (insideHook) return;
  insideHook = true;

  try {
    return hook(x);
  } catch {
    // A filter that throws may be the one keeping something private out.
    return null;
  } finally {
    insideHook = false;
  }
}

/**
 * `beforeSend`'s verdict on a view or an error: the item itself with no
 * hook; with one, what it returned for it - shown to it by its readable
 * names (readable.ts, beside this file), and turned back into the wire's - or nothing when it
 * dropped it.
 */
export function applyBeforeSend<T extends WireView | WireError>(
  type: "view" | "error",
  item: T,
): T | undefined {
  if (!config.beforeSend) return item;

  const names = type == "view" ? VIEW : ERROR;

  const event: any = runHook(config.beforeSend, {
    type,
    [type]: named(item, names),
  } as unknown as ObserveEvent);

  return event && event.type == type && event[type]
    ? named(event[type], names, true)
    : undefined;
}
