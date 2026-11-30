/**
 * What `init` was given and whether the SDK is running: read by every part
 * of the core, set only here.
 */
import type { ObserveOptions } from "./types";

declare const __SDK_VERSION__: string;
export const SDK_VERSION: string = __SDK_VERSION__;

const DEFAULT_ENDPOINT = "https://observe-api.nestjs.com";

export let config: ObserveOptions;

/** Where its own beacons go: every request under it is the SDK's, not the page's. */
export let ingestBase: string;
export let ingestUrl: string;
export let started = false;

/** The API refused the key or the origin: nothing more is recorded or sent while the page is open. */
export let disabled = false;

/** Bumped as the SDK is torn down: a send that outlives `close()` touches nothing of the next `init`. */
export let generation = 0;

export const log = (...args: unknown[]): void => {
  if (config?.debug) console.debug("[observe]", ...args);
};

/** Takes `init`'s options and works out where beacons go: from here on the SDK has started. */
export function configure(options: ObserveOptions): void {
  const cut = (value: unknown, max: number): string | undefined =>
    value == null ? undefined : String(value).slice(0, max);

  config = {
    ...options,
    release: cut(options.release, 64),
    environment: cut(options.environment, 32),
  };

  started = true;

  // Only the ingest path is its own: a first-party proxy at the site's own
  // origin leaves every other same-origin call the page's.
  ingestBase = `${(config.endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, "")}/browser/v1/`;

  try {
    ingestBase = new URL(ingestBase, location.href).href;
  } catch {}

  ingestUrl = ingestBase + encodeURIComponent(config.publicKey);
}

export function disable(): void {
  disabled = true;
}

/** Torn down. A send still out belongs to no SDK from here on: see `send` and `postBeacon`. */
export function stop(): void {
  generation++;
  started = disabled = false;
}
