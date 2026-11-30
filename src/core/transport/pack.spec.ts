import {
  MAX_BEACON_BYTES,
  pack as packItems,
  packing as packingItems,
  type Item,
  type Kind,
} from "./pack";
import type {
  WireAsset,
  WireBreadcrumb,
  WireCrash,
  WireCustomSpan,
  WireError,
  WireView,
} from "../types";

const head = { v: 1, sdk: "0.1.0", sid: "s_x", sr: 1 };
const bytes = (s: string) => new TextEncoder().encode(s).length;

const view = (i: number): WireView => ({
  id: `id-${i}`,
  rt: "/",
  url: "/",
  nav: "push",
  at: "2026-11-27T00:00:00.000Z",
});

const error = (msg: string, st = ""): WireError => ({
  cls: "Error",
  msg,
  st,
  h: true,
  at: "2026-11-27T00:00:00.000Z",
});

const span = (i: number): WireCustomSpan => ({
  vid: "id-0",
  s: `${i}`.padStart(16, "a"),
  n: `s${i}`,
  at: "2026-11-27T00:00:00.000Z",
  rt: "/",
  so: i,
  d: 1,
});

const crash = (i: number): WireCrash => ({
  lid: `id-${i}`,
  at: "2026-11-27T00:00:00.000Z",
});

/** Errors first, then views, as the client queues them. */
const items = <H>(
  views: [H, WireView][],
  errors: [H, WireError][],
): [H, Kind, Item][] => [
  ...errors.map(([h, e]): [H, Kind, Item] => [h, "errors", e]),
  ...views.map(([h, v]): [H, Kind, Item] => [h, "views", v]),
];

const pack = <H>(
  head: Record<string, unknown>,
  views: [H, WireView][],
  errors: [H, WireError][],
  drop?: (h: H) => void,
) => packItems(head, items(views, errors), drop);

const packing = <H>(
  head: Record<string, unknown>,
  views: [H, WireView][],
  errors: [H, WireError][],
) => packingItems(head, items(views, errors));

it("puts at most 20 views and 20 errors in a beacon, in the order given", () => {
  const views = Array.from(
    { length: 41 },
    (_, i) => [i, view(i)] as [number, WireView],
  );

  const errors = Array.from(
    { length: 25 },
    (_, i) => [i, error(`e${i}`)] as [number, WireError],
  );

  const batches = pack(head, views, errors);

  expect(batches.map((b) => [b.views.length, b.errors.length])).toEqual([
    [0, 20],
    [20, 5],
    [20, 0],
    [1, 0],
  ]);

  expect(JSON.parse(batches[1].body)).toEqual({
    ...head,
    views: views.slice(0, 20).map(([, v]) => v),
    errors: errors.slice(20).map(([, e]) => e),
    spans: [],
    crashes: [],
  });
});

it("puts at most 50 custom spans and 20 crash entries in a beacon, every beacon carrying all four arrays", () => {
  const list: [number, Kind, Item][] = [
    ...Array.from({ length: 21 }, (_, i): [number, Kind, Item] => [
      i,
      "crashes",
      crash(i),
    ]),
    ...Array.from({ length: 51 }, (_, i): [number, Kind, Item] => [
      100 + i,
      "spans",
      span(i),
    ]),
  ];

  const batches = packItems(head, list);

  expect(batches.map((b) => [b.crashes.length, b.spans.length])).toEqual([
    [20, 0],
    [1, 50],
    [0, 1],
  ]);

  expect(batches[1].spans).toEqual(list.slice(21, 71).map(([h]) => h));

  for (const b of batches)
    expect(Object.keys(JSON.parse(b.body))).toEqual([
      ...Object.keys(head),
      "views",
      "errors",
      "spans",
      "crashes",
    ]);

  expect(JSON.parse(batches[2].body).spans).toEqual([span(50)]);
});

it("keeps each beacon within 64 KiB of UTF-8, not of characters", () => {
  // 3 bytes per character: 10 of these are 30k characters but 90 KiB.
  const big = "€".repeat(3000);

  const errors = Array.from(
    { length: 10 },
    (_, i) => [i, error(`e${i}`, big)] as [number, WireError],
  );

  const batches = pack(head, [], errors);

  expect(batches.length).toBeGreaterThan(1);

  for (const b of batches)
    expect(bytes(b.body)).toBeLessThanOrEqual(MAX_BEACON_BYTES);

  expect(batches.flatMap((b) => b.errors)).toEqual(errors.map(([i]) => i));
});

it("shrinks an item too big for any beacon, and drops it if that is not enough", () => {
  const huge = error("x", "€".repeat(30000));
  const [batch] = pack(head, [], [[1, huge]]);

  expect(batch.errors).toEqual([1]);
  expect(JSON.parse(batch.body).errors[0].st).toHaveLength(4096);

  const hopeless: WireView = { ...view(0), url: "€".repeat(30000) };

  expect(pack(head, [[1, hopeless]], [])).toEqual([]);
});

it("sends nothing for nothing", () => {
  expect(pack(head, [], [])).toEqual([]);
});

it("hands what no beacon can carry to drop", () => {
  const dropped: number[] = [];
  const hopeless: WireView = { ...view(0), url: "€".repeat(30000) };

  expect(
    pack(
      head,
      [
        [1, hopeless],
        [2, view(2)],
      ],
      [],
      (h) => dropped.push(h as number),
    ),
  ).toHaveLength(1);

  expect(dropped).toEqual([1]);
});

it("serialises a beacon only when asked for it, so a caller that stops pays for no more", () => {
  const views = Array.from(
    { length: 45 },
    (_, i) => [i, view(i)] as [number, WireView],
  );

  const stringify = vi.spyOn(JSON, "stringify");

  try {
    const first = packing(head, views, []).next().value!;

    expect(first.views).toEqual(views.slice(0, 20).map(([i]) => i));

    // The empty beacon's size, 21 views measured (the 21st starts the next
    // beacon), and the first beacon's body: not the 45 views and 3 bodies.
    expect(stringify).toHaveBeenCalledTimes(23);
  } finally {
    stringify.mockRestore();
  }
});

describe("with breadcrumbs, attribution and assets", () => {
  /** 30 breadcrumbs of 200 three-byte characters: ~18 KiB of trail per error. */
  const trail = (tag: string): WireBreadcrumb[] =>
    Array.from({ length: 30 }, (_, i) => ({
      k: "console",
      o: 30 - i,
      m: `${tag}${i}`.padEnd(200, "€"),
      lv: "warn",
    }));

  it("keeps every beacon within 64 KiB when each error carries 30 breadcrumbs", () => {
    const errors = Array.from(
      { length: 20 },
      (_, i) =>
        [
          i,
          {
            ...error(
              `e${i}`,
              "    at f (https://app.test/a.js:1:1)\n".repeat(100),
            ),
            bc: trail(`e${i}-`),
          },
        ] as [number, WireError],
    );

    const batches = pack(head, [], errors);

    expect(batches.length).toBeGreaterThan(1);

    for (const b of batches)
      expect(bytes(b.body)).toBeLessThanOrEqual(MAX_BEACON_BYTES);

    // Nothing dropped or cut: every error, in order, with its whole trail.
    expect(batches.flatMap((b) => b.errors)).toEqual(errors.map(([i]) => i));

    const sent = batches.flatMap(
      (b) => JSON.parse(b.body).errors as WireError[],
    );

    expect(sent.map((e) => e.bc)).toEqual(errors.map(([, e]) => e.bc));
  });

  it("keeps an error's newest 10 breadcrumbs and nearest cause when it has to be shrunk", () => {
    const cause = {
      cls: "TypeError",
      msg: "€".repeat(512),
      st: "€".repeat(2048),
    };

    const huge = {
      ...error("x", "€".repeat(16384)),
      bc: trail("b"),
      cz: [cause, cause, cause],
    };

    const [batch] = pack(head, [], [[1, huge]]);
    const [sent] = JSON.parse(batch.body).errors as WireError[];

    expect(bytes(batch.body)).toBeLessThanOrEqual(MAX_BEACON_BYTES);
    expect(sent.st).toHaveLength(4096);
    expect(sent.bc).toEqual(huge.bc.slice(-10));
    expect(sent.cz).toEqual([cause]);
  });

  it("cuts a view's spans and assets when it has to be shrunk", () => {
    // 20 of ~3 KB each and a 15 KB URL: over 64 KiB until the assets are cut.
    const asset = (i: number): WireAsset => ({
      n: `/${"€".repeat(1000)}${i}.js`,
      k: "script",
      so: i,
      d: 100,
    });

    const big: WireView = {
      ...view(0),
      a: Array.from({ length: 20 }, (_, i) => asset(i)),
      t: [],
    };

    big.url = "€".repeat(5000);
    expect(bytes(JSON.stringify(big))).toBeGreaterThan(MAX_BEACON_BYTES);

    const [batch] = pack(head, [[1, big]], []);

    expect(bytes(batch.body)).toBeLessThanOrEqual(MAX_BEACON_BYTES);
    expect(JSON.parse(batch.body).views[0].a).toEqual(big.a!.slice(0, 10));
  });
});
