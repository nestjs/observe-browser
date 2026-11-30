import { MAX_QUEUED } from "../limits";
import type { WireCrash, WireCustomSpan, WireError } from "../types";
import type { Kind } from "./pack";

/** What travels apart from views: errors, custom spans and crash entries. */
export interface QueuedItem {
  kind: Exclude<Kind, "views">;
  item: WireError | WireCustomSpan | WireCrash;
  tries: number;
}

export let queue: QueuedItem[] = [];

/** Bumped by every drop, so a beacon in flight cannot bring dropped data back. */
export let dropEpoch = 0;

/** Queues an item to send; past MAX_QUEUED held errors, the oldest goes. */
export function enqueue(
  kind: QueuedItem["kind"],
  item: QueuedItem["item"],
): void {
  queue.push({ kind, item, tries: 0 });

  if (
    kind == "errors" &&
    queue.filter((queued) => queued.kind == kind).length > MAX_QUEUED
  ) {
    queue.splice(
      queue.findIndex((queued) => queued.kind == kind),
      1,
    );
  }
}

export function setQueue(next: QueuedItem[]): void {
  queue = next;
}

/** Nothing queued is sent, and nothing a beacon in flight carries comes back. */
export function dropQueue(): void {
  dropEpoch++;
  queue = [];
}
