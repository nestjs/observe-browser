/** The trail an error is sent with: what the page did before it. */
import { config } from "../context";
import { runHook } from "../hooks/hooks";
import { CRUMB, named } from "../hooks/readable";
import { isRecording } from "../session/session";
import type {
  BreadcrumbHint,
  BreadcrumbLevel,
  BreadcrumbOptions,
  WireBreadcrumb,
} from "../types";
import { maskUrls } from "../util/mask";
import { atMost, round } from "../util/numbers";
import { perfNow } from "../util/time";
import type { View } from "../views/views";

/**
 * A breadcrumb as the ring keeps it: `t` on the performance timeline. A
 * navigation keeps the two views (`f` → `v`) and is named when an error
 * takes it, by then by the route templates an adapter set after the change.
 */
export interface StoredBreadcrumb {
  k: WireBreadcrumb["k"];
  t: number;
  m?: string;
  f?: View;
  v?: View;
  sc?: number;
  d?: number;
  lv?: BreadcrumbLevel;
  /** The Error a console call printed: no breadcrumb of its own capture. */
  x?: unknown;
}

/** Breadcrumbs, oldest first, at most `maxBreadcrumbs` (0: off). */
let breadcrumbs: StoredBreadcrumb[] = [];
export let maxBreadcrumbs = 0;
export let breadcrumbOptions: BreadcrumbOptions = {};

/**
 * A console argument as a breadcrumb shows it: strings and other primitives
 * as they print, an Error as `Name: message`, an array as `[…]` and any other
 * object as `{…}` - its contents may be the user's data, and walking a big
 * one on every log would cost the page.
 */
export const printable = (value: unknown): string =>
  Object(value) !== value || value instanceof Error
    ? String(value)
    : Array.isArray(value)
      ? "[…]"
      : "{…}";

/**
 * Records a breadcrumb under the same consent as everything else: held in
 * memory while consent is pending, never recorded once refused or for an
 * unsampled session; past `beforeBreadcrumb`, which sees a navigation by its
 * routes as known now. One it keeps unchanged is still named when an error
 * takes it, by the templates an adapter set since.
 */
export function recordBreadcrumb(
  breadcrumb: Omit<StoredBreadcrumb, "t">,
): void {
  if (!maxBreadcrumbs || !isRecording()) return;

  if (config.beforeBreadcrumb) {
    const { f: from, v: to, x, ...shown } = breadcrumb;
    const message = from ? `${from.rt} → ${to!.rt}` : breadcrumb.m!;

    // Shown by its readable names, and what comes back turned into the wire's.
    const kept: BreadcrumbHint | null | undefined = named(
      runHook(config.beforeBreadcrumb, named({ ...shown, m: message }, CRUMB)),
      CRUMB,
      true,
    );

    if (!kept) return;

    if (!from || kept.m !== message)
      breadcrumb = { ...kept, m: String(kept.m), x };
  }

  if (breadcrumbs.push({ ...breadcrumb, t: perfNow() }) > maxBreadcrumbs)
    breadcrumbs.shift();
}

/**
 * The breadcrumbs as an error sent now carries them: `o` ms before it,
 * oldest first, messages masked then cut. Older than an hour they are left
 * off: the API reads such an offset as 0. So is a console line that printed
 * this error (React logs what a boundary caught before the boundary hears
 * of it): it is the error, not something before it.
 */
export function breadcrumbsFor(error: unknown): WireBreadcrumb[] {
  const time = perfNow();
  const out: WireBreadcrumb[] = [];

  for (const {
    k: kind,
    t: at,
    m: message,
    f: from,
    v: to,
    x,
    ...rest
  } of breadcrumbs) {
    const offset = round(time - at);

    if (offset < 36e5 && (x === undefined || x !== error)) {
      out.push({
        k: kind,
        o: Math.max(0, offset),
        m: maskUrls(from ? `${from.rt} → ${to!.rt}` : message!).slice(0, 200),
        ...rest,
      });
    }
  }

  return out;
}

/** `init`: which breadcrumbs are kept, and how many. */
export function configureBreadcrumbs(): void {
  breadcrumbOptions = config.breadcrumbs || {};

  maxBreadcrumbs =
    config.breadcrumbs === false ? 0 : atMost(breadcrumbOptions.max, 30);
}

export function clearBreadcrumbs(): void {
  breadcrumbs = [];
}

export function resetBreadcrumbs(): void {
  breadcrumbs = [];
  maxBreadcrumbs = 0;
}
