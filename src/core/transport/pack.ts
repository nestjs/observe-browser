import type { WireCrash, WireCustomSpan, WireError, WireView } from "../types";

/** The API refuses a beacon over 64 KiB (413). */
export const MAX_BEACON_BYTES = 65536;

/** What a beacon carries of each kind, at most: what the API takes in one. */
const MAX = { views: 20, errors: 20, spans: 50, crashes: 20 };

export type Kind = keyof typeof MAX;
export type Item = WireView | WireError | WireCustomSpan | WireCrash;

/** A beacon: its body, and the caller's handles of what it carries, by kind. */
export type Batch<H> = { body: string } & Record<Kind, H[]>;

const encoder = new TextEncoder();
const bytes = (s: string): number => encoder.encode(s).length;

const lists = <T>(): Record<Kind, T[]> => ({
  views: [],
  errors: [],
  spans: [],
  crashes: [],
});

/**
 * Splits what is queued into beacons of at most 64 KiB of UTF-8, and of each
 * kind at most what the API takes (20 views, 20 errors, 50 custom spans, 20
 * crash entries) - in the order given, which the caller makes the order of
 * what matters most: when not everything can go (the 64 KiB a page may
 * beacon as it is left), what is lost is the last of it. Every kind travels
 * apart from the others - errors and spans carry their view's id and route,
 * a view its error count - so none needs another in the same beacon, and
 * every beacon has all four arrays, empty or not. One beacon at a time: a
 * caller that stops early (a refused sendBeacon) has not paid to serialise
 * the rest. An item too big for a beacon of its own is shrunk (a stack cut,
 * spans, assets, causes and old breadcrumbs dropped) and, if it still does
 * not fit, handed to `drop` and left out.
 *
 * Items come with the caller's handle so the caller can tell which ones a
 * beacon that was refused, or not sent, carried.
 */
export function* packing<H>(
  head: Record<string, unknown>,
  items: Iterable<[H, Kind, Item]>,
  drop: (handle: H) => void = () => {},
): Generator<Batch<H>> {
  const base = bytes(JSON.stringify({ ...head, ...lists() }));
  let wire = lists<Item>();
  let batch: Batch<H> = { body: "", ...lists<H>() };
  let size = base;
  let count = 0;

  const close = () => (
    (batch.body = JSON.stringify({ ...head, ...wire })), batch
  );

  // Read as they are packed: a lazy source (views wired on demand) is
  // only read as far as the beacons asked for.
  for (let [handle, kind, item] of items) {
    // +1 for the comma between items.
    let n = bytes(JSON.stringify(item)) + 1;

    if (base + n > MAX_BEACON_BYTES) {
      item = shrink(item);
      n = bytes(JSON.stringify(item)) + 1;

      if (base + n > MAX_BEACON_BYTES) {
        drop(handle);
        continue;
      }
    }

    if (size + n > MAX_BEACON_BYTES || wire[kind].length >= MAX[kind]) {
      if (count) yield close();
      wire = lists();
      batch = { body: "", ...lists() };
      size = base;
      count = 0;
    }

    size += n;
    count++;
    wire[kind].push(item);
    batch[kind].push(handle);
  }

  if (count) yield close();
}

/** Every beacon `packing` makes, at once. */
export function pack<H>(
  head: Record<string, unknown>,
  items: Iterable<[H, Kind, Item]>,
  drop?: (handle: H) => void,
): Batch<H>[] {
  return [...packing(head, items, drop)];
}

/** An item cut down: fewer spans and assets, a shorter stack, the nearest cause, the newest breadcrumbs. */
function shrink(item: Item): Item {
  if ("nav" in item)
    return { ...item, t: item.t?.slice(0, 10), a: item.a?.slice(0, 10) };

  if (!("cls" in item)) return item;

  return {
    ...item,
    st: item.st?.slice(0, 4096),
    fr: item.fr?.slice(0, 10),
    msg: item.msg.slice(0, 256),
    bc: item.bc?.slice(-10),
    cz: item.cz?.slice(0, 1),
  };
}
