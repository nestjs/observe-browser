// @vitest-environment node
import { CRUMB, ERROR, named, SPAN, VIEW } from "./readable";
import type { WireCustomSpan, WireError, WireView } from "../types";

const view: WireView = {
  id: "0193a1b2-0000-7000-8000-000000000001",
  rt: "/orders/:id",
  url: "/orders/8812?token=%5BREDACTED%5D",
  nav: "push",
  at: "2026-11-30T10:00:00.000Z",
  vit: { lcp: 1200, inp: 80, cls: 0.02, fcp: 600, ttfb: 90 },
  ld: 340,
  fm: 120,
  t: [
    {
      n: "GET /api/orders/:id",
      s: "a1b2c3d4e5f60718",
      so: 12,
      d: 40,
      sc: 200,
      m: "GET",
      h: "api.example.com",
      p: 1,
      tr: "f".repeat(32),
      ui: "button#pay",
    },
    { n: "button#pay", s: "b1b2c3d4e5f60718", so: 10, d: 60, k: "click", p: 0 },
  ],
  ec: 2,
  va: {
    inp: {
      el: "button#pay",
      it: "pointer",
      id: 4,
      pd: 60,
      pr: 16,
      sc: { u: "/assets/app.js", f: "onPay", d: 55 },
    },
    lcp: {
      el: "img.hero",
      u: "/hero.png",
      ttfb: 90,
      rld: 10,
      rlt: 300,
      erd: 20,
    },
    cls: { el: "div.banner" },
  },
  a: [{ n: "/assets/app.js", k: "script", so: 5, d: 120, sz: 48211, rb: 1 }],
};

const error: WireError = {
  vid: view.id,
  cls: "TypeError",
  msg: "Cannot read properties of undefined (reading 'id')",
  st: "TypeError: …\n    at render (https://app.example.com/assets/app.js:10:5)",
  fr: [
    {
      fn: "render",
      u: "https://app.example.com/assets/app.js",
      l: 10,
      c: 5,
      di: "0193a1b2-0000-4000-8000-00000000000d",
    },
  ],
  h: false,
  at: "2026-11-30T10:00:01.000Z",
  rt: "/orders/:id",
  tg: { cart: "c1", cls: "a tag named like a wire key" },
  bc: [
    { k: "click", o: 900, m: "button#pay" },
    { k: "fetch", o: 400, m: "GET /api/orders/8812", sc: 500, d: 310 },
    { k: "console", o: 20, m: "retrying", lv: "warn" },
  ],
  cz: [
    {
      cls: "RangeError",
      msg: "out of range",
      st: "RangeError: …",
      fr: [{ fn: "?", u: "https://app.example.com/assets/app.js", l: 2, c: 9 }],
    },
  ],
  url: "/orders/8812",
  ref: "https://www.example.com/pricing",
  ex: { code: "E_ORDER", status: 500, m: "extra data named like a wire key" },
};

const span: WireCustomSpan = {
  vid: view.id,
  s: "c1b2c3d4e5f60718",
  pa: "d1b2c3d4e5f60718",
  n: "checkout",
  op: "cart",
  at: "2026-11-30T10:00:02.000Z",
  rt: "/orders/:id",
  so: 1500,
  d: 220,
  f: 1,
  fc: "RangeError",
  tg: { step: 2, n: "a tag named like a wire key" },
};

it("shows a view by readable names, nested ones too", () => {
  expect(named(view, VIEW)).toEqual({
    id: view.id,
    route: "/orders/:id",
    url: view.url,
    navigation: "push",
    startedAt: view.at,
    vitals: view.vit,
    loadTime: 340,
    requestTime: 120,
    requests: [
      {
        name: "GET /api/orders/:id",
        spanId: "a1b2c3d4e5f60718",
        startOffset: 12,
        duration: 40,
        status: 200,
        method: "GET",
        host: "api.example.com",
        propagated: 1,
        traceId: "f".repeat(32),
        element: "button#pay",
      },
      {
        name: "button#pay",
        spanId: "b1b2c3d4e5f60718",
        startOffset: 10,
        duration: 60,
        kind: "click",
        propagated: 0,
      },
    ],
    errorCount: 2,
    attribution: {
      inp: {
        element: "button#pay",
        interactionType: "pointer",
        inputDelay: 4,
        processingDuration: 60,
        presentationDelay: 16,
        script: { url: "/assets/app.js", function: "onPay", duration: 55 },
      },
      lcp: {
        element: "img.hero",
        url: "/hero.png",
        timeToFirstByte: 90,
        resourceLoadDelay: 10,
        resourceLoadDuration: 300,
        elementRenderDelay: 20,
      },
      cls: { element: "div.banner" },
    },
    assets: [
      {
        url: "/assets/app.js",
        kind: "script",
        startOffset: 5,
        duration: 120,
        size: 48211,
        renderBlocking: 1,
      },
    ],
  });
});

it("shows an error by readable names, and leaves the application's own keys alone", () => {
  const shown = named(error, ERROR);

  expect(shown).toMatchObject({
    viewId: view.id,
    name: "TypeError",
    message: error.msg,
    stack: error.st,
    handled: false,
    timestamp: error.at,
    route: "/orders/:id",
    referrer: error.ref,
    frames: [
      {
        function: "render",
        url: "https://app.example.com/assets/app.js",
        line: 10,
        column: 5,
        debugId: "0193a1b2-0000-4000-8000-00000000000d",
      },
    ],
    breadcrumbs: [
      { type: "click", msAgo: 900, message: "button#pay" },
      {
        type: "fetch",
        msAgo: 400,
        message: "GET /api/orders/8812",
        status: 500,
        duration: 310,
      },
      { type: "console", msAgo: 20, message: "retrying", level: "warn" },
    ],
    causes: [
      {
        name: "RangeError",
        message: "out of range",
        stack: "RangeError: …",
        frames: [
          {
            function: "?",
            url: "https://app.example.com/assets/app.js",
            line: 2,
            column: 9,
          },
        ],
      },
    ],
  });

  // Tags and extra data are the application's: a key that happens to be a wire key stays.
  expect(shown.tags).toEqual(error.tg);
  expect(shown.extra).toEqual(error.ex);
});

it("turns what a hook returns back into exactly the wire it was shown", () => {
  expect(named(named(view, VIEW), VIEW, true)).toEqual(view);
  expect(named(named(error, ERROR), ERROR, true)).toEqual(error);
  expect(named(named(span, SPAN), SPAN, true)).toEqual(span);

  const crumb = {
    k: "fetch",
    m: "GET /api/orders/1",
    sc: 200,
    d: 12,
    lv: "info",
  };

  expect(named(crumb, CRUMB)).toEqual({
    type: "fetch",
    message: "GET /api/orders/1",
    status: 200,
    duration: 12,
    level: "info",
  });

  expect(named(named(crumb, CRUMB), CRUMB, true)).toEqual(crumb);
});

it("passes through what it has no name for, a hook's null, and keys an object should not have", () => {
  expect(
    named({ rt: "/", added: 1, constructor: "c", toString: "t" }, VIEW),
  ).toEqual({ route: "/", added: 1, constructor: "c", toString: "t" });

  expect(
    named({ route: "/", added: 1, hasOwnProperty: "h" }, VIEW, true),
  ).toEqual({ rt: "/", added: 1, hasOwnProperty: "h" });

  for (const nothing of [null, undefined, 0, "", false])
    expect(named(nothing, VIEW)).toBe(nothing);

  // Every readable name is distinct within its object, or going back would lose a field.
  for (const table of [VIEW, ERROR, SPAN, CRUMB]) {
    const names = Object.values(table).map((entry) =>
      typeof entry == "string" ? entry : entry[0],
    );

    expect(new Set(names).size).toBe(names.length);
    for (const wire of Object.keys(table)) expect(names).not.toContain(wire);
  }
});
