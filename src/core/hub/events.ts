/** What the add-ons listen for, and the core telling them. */
import type { HubEvents, ObserveHub } from "../types";

/** The add-ons' handlers, by event. */
let listeners: { [K in keyof HubEvents]?: HubEvents[K][] } = {};

export const addListener: ObserveHub["on"] = (kind, fn) =>
  void (listeners[kind] ||= [] as any).push(fn);

export function emit<K extends keyof HubEvents>(
  kind: K,
  ...args: Parameters<HubEvents[K]>
): void {
  for (const fn of listeners[kind] || []) {
    try {
      (fn as any)(...args);
    } catch {
      // An add-on that throws is not the page's problem.
    }
  }
}

export function resetHub(): void {
  listeners = {};
}
