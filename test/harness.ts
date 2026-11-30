import { vi } from "vitest";
import { client, teardown } from "../src/core/client";
import type {
  ObserveOptions,
  WireCrash,
  WireCustomSpan,
  WireError,
  WireView,
} from "../src/core/types";

export const ENDPOINT = "https://ingest.test";
export const PUBLIC_KEY = "pk_test0000000000000000000000000000";
export const INGEST_URL = `${ENDPOINT}/browser/v1/${PUBLIC_KEY}`;

export const UUIDV7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The 48-bit millisecond timestamp a UUIDv7 starts with. */
export const mintedAt = (id: string) =>
  parseInt(id.replace(/-/g, "").slice(0, 12), 16);

export interface Beacon {
  v: number;
  sdk: string;
  rel?: string;
  env?: string;
  sid: string;
  uid?: string;
  sr: number;
  ua: { b: string; bv: string; os: string; dc: string };
  views: WireView[];
  errors: WireError[];
  spans: WireCustomSpan[];
  crashes: WireCrash[];
}

export interface Harness {
  /** Beacons sent by fetch, with the options they were sent with. */
  posts: { url: string; body: Beacon; init: RequestInit; raw: string }[];
  /** Beacons sent by sendBeacon. */
  beacons: Beacon[];
  /** Requests the page made itself (not to the ingest endpoint). */
  calls: { input: RequestInfo | URL; init?: RequestInit; headers: Headers }[];
  /** What the ingest endpoint answers next. */
  reply: () => Response;
  beaconAccepts: boolean;
  /** Every view, error, custom span and crash entry sent, either way, in order. */
  views(): WireView[];
  errors(): WireError[];
  spans(): WireCustomSpan[];
  crashes(): WireCrash[];
  /** Moves the performance timeline and the timers forward. */
  advance(ms: number): Promise<void>;
  hide(): void;
}

export const json = (
  body: unknown,
  status = 202,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/**
 * A page with the SDK's network edges replaced: `fetch` answers from
 * `reply` for the ingest endpoint and 200 `{}` for anything else,
 * `navigator.sendBeacon` records, and the performance timeline is a number
 * the test moves.
 */
export function createHarness(): Harness {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });

  sessionStorage.clear();
  history.replaceState(null, "", "/");

  const h: Harness = {
    posts: [],
    beacons: [],
    calls: [],
    reply: () => json({ ok: true, serverTime: new Date().toISOString() }),
    beaconAccepts: true,
    views: () =>
      [...h.posts.map((p) => p.body), ...h.beacons].flatMap((b) => b.views),
    errors: () =>
      [...h.posts.map((p) => p.body), ...h.beacons].flatMap((b) => b.errors),
    spans: () =>
      [...h.posts.map((p) => p.body), ...h.beacons].flatMap((b) => b.spans),
    crashes: () =>
      [...h.posts.map((p) => p.body), ...h.beacons].flatMap((b) => b.crashes),
    async advance(ms) {
      await vi.advanceTimersByTimeAsync(ms);
    },
    hide() {
      Object.defineProperty(document, "visibilityState", {
        value: "hidden",
        configurable: true,
      });

      document.dispatchEvent(new Event("visibilitychange"));

      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
    },
  };

  // The performance timeline runs on the fake clock, so it moves with the
  // timers - and inside them - as it would in a page.
  const origin = Date.now();

  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - origin);

  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url === INGEST_URL && init?.method === "POST") {
        const raw = String(init?.body);

        h.posts.push({ url, body: JSON.parse(raw), init: init!, raw });

        return h.reply();
      }

      const headers = new Headers(
        init?.headers || (input instanceof Request ? input.headers : undefined),
      );

      h.calls.push({ input, init, headers });

      return new Response("{}", { status: 200 });
    },
  ) as typeof fetch;

  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: vi.fn((url: string, body: string) => {
      if (!h.beaconAccepts) return false;
      expect(url).toBe(INGEST_URL);
      expect(typeof body).toBe("string");
      h.beacons.push(JSON.parse(body));

      return true;
    }),
  });

  return h;
}

export function start(options: Partial<ObserveOptions> = {}): typeof client {
  client.init({ publicKey: PUBLIC_KEY, endpoint: ENDPOINT, ...options });
  return client;
}

export function stop(): void {
  teardown();
  vi.useRealTimers();
}
