/** Sending: what is ready, one beacon at a time, and what a reply changes. */
import {
  disable,
  disabled,
  ingestUrl,
  generation,
  log,
  started,
} from "../context";
import { dropAll } from "../drop";
import { insideHook } from "../hooks/hooks";
import { nativeFetch } from "../requests/fetch";
import {
  lowerSampleRate,
  isSampled,
  saveSession,
  session,
  consentState,
} from "../session/session";
import { onTeardown, on } from "../undo";
import { setClockOffset } from "../util/ids";
import { round } from "../util/numbers";
import { perfNow } from "../util/time";
import { currentView, views, type View } from "../views/views";
import { packing, type Batch, type Kind } from "./pack";
import { dropEpoch, queue, setQueue, type QueuedItem } from "./queue";
import { beaconHead, toWireView } from "./wire";

const MAX_TRIES = 3;
const FLUSH_MS = 5000;

/** A beacon with no reply after this long is given up on: the next is not held behind it. */
const SEND_TIMEOUT_MS = 15000;

let sending = false;

/** The send under way, or the last one: what `flush()` waits for. */
let lastSend: Promise<void> = Promise.resolve();
let bestRoundTrip = Infinity;

/** Network failures in a row, and when to try again after the last. */
let failures = 0;
let retryAt = 0;

/**
 * Whether anything may be sent now. `leaving` is the hide-time flush: it
 * honours a pause the API asked for, but not the wait after a failed send -
 * the page may never get another chance, and `sendBeacon` costs nothing to try.
 */
const canSend = (leaving?: boolean): boolean =>
  started &&
  consentState === "granted" &&
  !disabled &&
  isSampled() &&
  Date.now() >= Math.max(session.pu || 0, leaving ? 0 : retryAt);

/**
 * What is ready, in beacons. A closed view waits a second (an INP entry or
 * a request can land just after the navigation that closed it), and up to
 * 30 s for requests it started; `all` sends every closed view now, and
 * `current` the open one too - when the page is being hidden.
 */
function readyBatches(all: boolean, current: boolean) {
  const time = perfNow();

  // What matters most goes first, should not everything fit: crash
  // entries, errors, custom spans, then views - wired (and shown to
  // beforeSend) as the packer reaches them: a caller that takes one beacon
  // pays for that beacon's views.
  function* ready(): Generator<[View | QueuedItem, Kind, any]> {
    for (const kind of ["crashes", "errors", "spans"] as const) {
      for (const queued of queue)
        if (queued.kind == kind) yield [queued, kind, queued.item];
    }

    for (const view of views) {
      if (view.done) continue;

      const closed = view.end != null;

      if (
        closed
          ? all ||
            (time - view.end! >= 1000 &&
              (!view.inFlight || time - view.end! > 30000))
          : current
      ) {
        const wire = toWireView(view);

        if (wire) yield [view, "views", wire];
        else view.done = true;
      }
    }
  }

  // Whatever no beacon could carry is dropped rather than retried forever.
  return packing(beaconHead(), ready(), (dropped) => {
    if ("hexId" in dropped) dropped.done = true;
    else setQueue(queue.filter((queued) => queued !== dropped));
  });
}

/** What a beacon carries apart from views. */
const queuedIn = (batch: Batch<any>): QueuedItem[] => [
  ...batch.crashes,
  ...batch.errors,
  ...batch.spans,
];

function markTaken(batch: Batch<any>): void {
  for (const view of batch.views as View[]) {
    view.done = true;

    // Sent while still open: see `handleNavigation`.
    if (view.end == null) view.sentOpenAt = perfNow();
  }

  const out = queuedIn(batch);

  setQueue(queue.filter((queued) => !out.includes(queued)));
}

/** Sends what is ready; with a send under way, waits for that one. */
export function flush(all = true): Promise<void> {
  return sending ? lastSend : (lastSend = send(all));
}

async function send(all: boolean): Promise<void> {
  // From inside a hook it would wire views past beforeSend, which drops
  // what a hook sets off: nothing, there.
  if (!canSend() || sending || insideHook) return;
  sending = true;

  const mine = generation;
  let beaconsSent = 0;

  try {
    // One beacon at a time, packed from what is held then: a page holding
    // all it can (after a pause, or until consent) is not serialised in one
    // task, and what a hide-time flush sent while a reply was awaited - the
    // tab switched away - is not sent again.
    for (;;) {
      const batch = readyBatches(all, false).next().value;

      if (!batch) break;
      markTaken(batch);

      const at = dropEpoch;
      const outcome = await postBeacon(batch.body, !beaconsSent++);

      // Closed while the beacon was out: what it carried is not handed to
      // whatever `init` started since.
      if (mine !== generation) return;

      if (outcome) {
        // Nothing comes back that consent(false) or a lower rate dropped
        // while the beacon was out.
        if (at === dropEpoch) {
          // A view is retried only when it cannot have been stored - a 5xx,
          // or no network at all - since every copy received is stored as a
          // view of its own; so is a custom span. An error stored twice only counts
          // twice, and a crash entry stored twice is stored once.
          for (const view of batch.views)
            view.done =
              outcome == RETRY_UNLESS_VIEW || ++view.tries >= MAX_TRIES;

          setQueue([
            ...queuedIn(batch).filter(
              (queued) =>
                (queued.kind != "spans" || outcome != RETRY_UNLESS_VIEW) &&
                ++queued.tries < MAX_TRIES,
            ),
            ...queue,
          ]);
        }

        break;
      }

      if (!canSend()) break;
    }
  } finally {
    // Not a later SDK's flag, which may be sending by now.
    if (mine === generation) sending = false;
  }
}

/**
 * On the way out: everything, the open view included, by `sendBeacon`,
 * packed one beacon at a time - the browser takes 64 KiB of beacons a page
 * at most, and what it refuses is not worth serialising.
 */
export function flushOnHide(): void {
  if (!canSend(true)) return;

  for (const batch of readyBatches(true, true)) {
    let ok = false;

    try {
      ok = navigator.sendBeacon(ingestUrl, batch.body);
    } catch {
      // No sendBeacon, or it refused: what is left goes on the next flush.
    }

    if (!ok) break;
    markTaken(batch);
  }
}

const RETRY = 1;
const RETRY_UNLESS_VIEW = 2;

/**
 * One beacon by fetch: 0 when it is done with (accepted, or refused for
 * good), RETRY when nothing can have been stored, RETRY_UNLESS_VIEW when
 * the request may have arrived but its reply did not (a reply CORS blocks
 * reads as a network error).
 *
 * Only a flush's first beacon is `keepalive`. The 64 KiB keepalive budget is
 * the page's, and Firefox frees a request's share only some time after it
 * ends: the next keepalive beacon of a burst is refused, which reads like a
 * network failure, and nothing tells a refusal from a request that arrived.
 */
async function postBeacon(body: string, keepalive: boolean): Promise<number> {
  const sentAt = Date.now();
  const mine = generation;
  let exchanged: Awaited<ReturnType<typeof exchange>>;

  try {
    exchanged = await exchange(body, keepalive);
  } catch {
    if (mine === generation) backOff();
    return navigator.onLine === false ? RETRY : RETRY_UNLESS_VIEW;
  }

  // Closed while it was out: the reply is no word to whatever runs now.
  if (mine !== generation) return 0;

  const [res, reply, receivedAt] = exchanged;

  heedReply(res, reply, sentAt, receivedAt - sentAt);
  log("sent", res.status, reply);

  return res.status < 500 ? 0 : RETRY;
}

/** Waits longer after each failure in a row: 10 s, 20 s, … up to 5 minutes. */
function backOff(): void {
  retryAt = Date.now() + Math.min(300, 10 * 2 ** failures++) * 1000;
}

/**
 * Posts a beacon and reads its reply: the response, its JSON (empty when it
 * is none) and when the response arrived. Given up on after
 * SEND_TIMEOUT_MS: a collector that takes the request and never answers
 * would otherwise hold every later beacon behind this one for as long as
 * the page lives.
 */
async function exchange(
  body: string,
  keepalive: boolean,
): Promise<[res: Response, reply: any, receivedAt: number]> {
  const abort =
    typeof AbortController == "function" ? new AbortController() : undefined;

  const timer = setTimeout(() => abort?.abort(), SEND_TIMEOUT_MS);

  try {
    const res = await nativeFetch(ingestUrl, {
      method: "POST",
      body,
      keepalive,
      credentials: "omit",
      headers: { "content-type": "text/plain;charset=UTF-8" },
      signal: abort?.signal,
    });

    const receivedAt = Date.now();

    try {
      return [res, await res.json(), receivedAt];
    } catch {
      return [res, {}, receivedAt];
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a reply changes: the wait after a failing server, the clock's
 * offset, a pause the API asks for, the session's rate, and whether
 * anything more is recorded at all.
 */
function heedReply(
  res: Response,
  reply: any,
  sentAt: number,
  roundTrip: number,
): void {
  // A 5xx is retried, and waited out like a failure: the server is in trouble.
  if (res.status < 500) failures = 0;
  else backOff();

  const serverTime = Date.parse(reply?.serverTime);

  // The reply with the shortest round trip says the most about the offset.
  if (serverTime && roundTrip <= bestRoundTrip) {
    bestRoundTrip = roundTrip;
    setClockOffset((session.off = round(serverTime - sentAt - roundTrip / 2)));
  }

  const pause =
    +reply?.pauseSeconds ||
    (res.status == 429 ? +(res.headers.get("retry-after") || 60) : 0);

  if (pause > 0) session.pu = Date.now() + pause * 1000;
  if (lowerSampleRate(reply?.sampleRate)) dropAll();

  // An unknown or revoked key, or an origin the app does not allow, will
  // not start working while this page is open: what is held is let go, and
  // nothing more is recorded or propagated.
  if (res.status == 401 || res.status == 403) {
    disable();
    dropAll();
  }

  saveSession();
}

/** Sends as the page is hidden or left, and every few seconds while it is open. */
export function scheduleFlushes(): void {
  on(document, "visibilitychange", () => {
    if (document.visibilityState == "hidden") flushOnHide();
    // Shown again: the view sent as the tab was hidden is over, and what
    // comes next starts a view of its own from here (see `handleNavigation`).
    else if (currentView.sentOpenAt != null) currentView.sentOpenAt = perfNow();
  });

  on(window, "pagehide", flushOnHide);

  const timer = setInterval(() => flush(false), FLUSH_MS);

  onTeardown(() => clearInterval(timer));
}

export function resetSending(): void {
  lastSend = Promise.resolve();
  sending = false;
  bestRoundTrip = Infinity;
  failures = retryAt = 0;
}
