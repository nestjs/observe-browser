/**
 * Ids and the clock they are minted on.
 *
 * A view's id is its trace id, and the collector looks a UUIDv7 trace id up
 * by the time in its first 48 bits (the same
 * layout as the Nest agent's `uuidv7`). A browser clock can be minutes off, so
 * ids are minted on the clock corrected by the offset the ingest replies'
 * `serverTime` gives - otherwise the trace a backend request adopted from this
 * page would be looked for in the wrong window.
 */

let offset = 0;

/** Milliseconds the server's clock is ahead of this browser's. */
export const clockOffset = (): number => offset;

export const setClockOffset = (ms: number): void => {
  offset = ms;
};

/** Epoch milliseconds on the corrected clock. */
export const now = (): number => Date.now() + offset;

export const randomBytes = (n: number): Uint8Array =>
  crypto.getRandomValues(new Uint8Array(n));

const hex = (bytes: Uint8Array): string => {
  let out = "";

  for (const b of bytes) out += (b < 16 ? "0" : "") + b.toString(16);

  return out;
};

/** RFC 9562 version 7: 48 bits of `ms`, version, 74 random bits, variant. */
export function uuidv7(ms: number = now()): string {
  const b = randomBytes(16);

  for (let i = 5, t = ms; i >= 0; i--, t = Math.floor(t / 256)) {
    b[i] = t % 256;
  }

  b[6] = 0x70 | (b[6] & 0x0f);
  b[8] = 0x80 | (b[8] & 0x3f);

  const h = hex(b);

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A W3C span id: 16 lowercase hex digits, never all zeros. */
export function spanId(): string {
  for (;;) {
    const id = hex(randomBytes(8));

    if (id !== "0000000000000000") return id;
  }
}

/**
 * Whether 32 hex digits are a UUIDv7 written without dashes: version 7,
 * variant `10`. The agent adopts a browser `traceparent` only for such ids.
 */
export const isUuidv7Hex = (id: string): boolean =>
  /^[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/.test(id);

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export const randomBase62 = (n: number): string =>
  Array.from(randomBytes(n), (b) => BASE62[b % 62]).join("");
