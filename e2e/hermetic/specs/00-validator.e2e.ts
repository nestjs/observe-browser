/**
 * The validator itself, before any browser: a beacon written from the
 * contract's own examples passes, and each way of breaking the contract is
 * caught. Without this, every scenario's "no violations" would be vacuous.
 */
import { describe, expect, it } from "vitest";
import { validateBeacon } from "../harness/validate";

const origin = "http://127.0.0.1:5000";
const now = Date.now();
const at = new Date(now - 2000).toISOString();
const ctx = { pageOrigin: origin, serverNow: now };
const ID = "0192f3a1-7c4e-7b21-9a3d-5f0e2c8b1a44";
const DEBUG_ID = "6f1e5c2a-9b3d-4e8f-a1c2-3d4e5f6a7b8c";

const valid = (): any => ({
  v: 1,
  sdk: "0.1.0",
  rel: "2f1c9e7",
  env: "production",
  sid: "s_7Hq2kP9xAbCdEfGh",
  uid: "u_123",
  sr: 0.25,
  ua: { b: "Chrome", bv: "131", os: "macOS", dc: "desktop" },
  views: [
    {
      id: ID,
      rt: "/orders/:id",
      url: "/orders/8812?coupon=X&token=%5BREDACTED%5D",
      nav: "load",
      at,
      vit: { lcp: 1840, inp: 96, cls: 0.04, fcp: 910, ttfb: 180 },
      ld: 2310,
      fm: 640,
      ec: 2,
      t: [
        { n: "GET /api/orders/:id", s: "5f0e2c8b1a440001", so: 220, d: 312, sc: 200, m: "GET", h: "api.example.com", p: 1 },
        { n: "GET /api/me", s: "5f0e2c8b1a440002", so: 1, d: 2, sc: 0, m: "GET", h: "api.example.com:8443", p: 1, tr: "4bf92f3577b34da6a3ce929d0e0e4736" },
        // The add-ons' click and long frame.
        { n: "button#pay.btn-primary", s: "5f0e2c8b1a440003", so: 5, d: 320, k: "click", p: 0 },
        { n: "/assets/checkout-9a1b.js onSubmit", s: "5f0e2c8b1a440004", so: 900, d: 130, k: "lf", p: 0 },
      ],
      va: {
        inp: { el: "button#pay", it: "pointer", id: 12, pd: 820, pr: 40, sc: { u: "/assets/checkout-9a1b.js", f: "onSubmit", d: 790 } },
        lcp: { el: "img.hero", u: "https://cdn.example.com/hero.avif", ttfb: 180, rld: 420, rlt: 900, erd: 340 },
        cls: { el: "div.promo-banner" },
      },
      a: [
        { n: "https://reviews.trustbadge.io/widget.js", k: "script", so: 120, d: 268, sz: 48213, rb: 1 },
        { n: "/site.css", k: "css", so: 5, d: 60 },
      ],
    },
  ],
  errors: [
    {
      vid: ID,
      cls: "TypeError",
      msg: "Cannot read properties of undefined (reading 'id')",
      st: "TypeError: …\n    at renderOrder (https://app.example.com/assets/index-3f9c2a.js?v=1&token=%5BREDACTED%5D:1:18234)",
      fr: [{ fn: "renderOrder", u: "https://app.example.com/assets/index-3f9c2a.js", l: 1, c: 18234, di: DEBUG_ID }],
      h: false,
      at,
      rt: "/orders/:id",
      tg: { feature: "checkout" },
      cz: [
        {
          cls: "TypeError",
          msg: "Failed to fetch",
          st: "TypeError: Failed to fetch\n    at loadOrder (https://app.example.com/assets/index-3f9c2a.js:1:9000)",
          fr: [{ fn: "loadOrder", u: "https://app.example.com/assets/index-3f9c2a.js", l: 1, c: 9000, di: DEBUG_ID }],
        },
        { cls: "Error", msg: "offline" },
      ],
      url: "/orders/8812?coupon=X&token=%5BREDACTED%5D",
      ref: "https://www.google.com/",
      ex: { code: "E_ORDER", status: 404, retryable: false },
      bc: [
        { k: "nav", o: 5200, m: "/products/:slug → /checkout" },
        { k: "click", o: 3200, m: "button#pay.btn-primary" },
        { k: "fetch", o: 800, m: "POST /api/orders", sc: 500, d: 312 },
        { k: "console", o: 120, m: "Order total missing {…}", lv: "warn" },
        { k: "custom", o: 40, m: "coupon applied", lv: "info" },
      ],
    },
  ],
  spans: [
    {
      vid: ID,
      s: "5f0e2c8b1a440010",
      n: "render checkout",
      op: "ui.render",
      at,
      rt: "/orders/:id",
      so: 1100,
      d: 35,
      tg: { "cart.size": 3, coupon: "SPRING", express: true },
    },
    { vid: ID, s: "5f0e2c8b1a440011", pa: "5f0e2c8b1a440010", n: "apply coupon", at, rt: "/orders/:id", so: 1102, d: 12, f: 1, fc: "TypeError" },
  ],
  crashes: [{ lid: ID, at }],
});

/** A copy of the valid beacon, changed by `edit`, must be refused with `expected` in a problem. */
const breaks: [string, (b: any) => void, string][] = [
  ["a UUIDv4 view id", (b) => (b.views[0].id = "0192f3a1-7c4e-4b21-9a3d-5f0e2c8b1a44"), "views[0].id"],
  ["21 views", (b) => (b.views = Array.from({ length: 21 }, () => valid().views[0])), "21 views, over 20"],
  ["21 errors", (b) => (b.errors = Array.from({ length: 21 }, () => valid().errors[0])), "21 errors, over 20"],
  ["a long name for a short key", (b) => ((b.views[0].route = "/x"), delete b.views[0].rt), 'unknown key "route"'],
  ["an unknown top-level key", (b) => (b.version = 1), 'unknown key "version"'],
  ["v: 2", (b) => (b.v = 2), "v: 2, not 1"],
  ["sr: 0", (b) => (b.sr = 0), "sr: 0 not in (0, 1]"],
  ["a device class not in the list", (b) => (b.ua.dc = "phone"), "ua.dc"],
  ["a sid over 32", (b) => (b.sid = "s_" + "x".repeat(31)), "sid: 33 chars, over 32"],
  ["a message over 1024", (b) => (b.errors[0].msg = "x".repeat(1025)), "errors[0].msg: 1025 chars, over 1024"],
  ["a stack over 16 KiB", (b) => (b.errors[0].st = "x".repeat(16 * 1024 + 1)), "errors[0].st"],
  ["an unmasked token in a view URL", (b) => (b.views[0].url = "/orders/1?token=abc"), '"token" not masked'],
  ["an unmasked token in a stack", (b) => (b.errors[0].st = "Error\n    at https://x.test/a.js?sig=zz:1:2"), '"sig" not masked'],
  ["a full URL as a view URL", (b) => (b.views[0].url = "https://app.example.com/orders/1"), "views[0].url"],
  ["a query in an asset name", (b) => (b.views[0].a[1].n = "/site.css?v=3"), "query or fragment not stripped"],
  ["a same-origin asset sent with its origin", (b) => (b.views[0].a[1].n = `${origin}/site.css`), "the page's own origin is sent as a path"],
  ["an asset kind not in the list", (b) => (b.views[0].a[1].k = "stylesheet"), "views[0].a[1].k"],
  ["rb: true", (b) => (b.views[0].a[0].rb = true), "views[0].a[0].rb"],
  ["sz: 0", (b) => (b.views[0].a[0].sz = 0), "views[0].a[0].sz"],
  ["21 assets", (b) => (b.views[0].a = Array.from({ length: 21 }, () => ({ n: "/a.js", k: "script", so: 1, d: 60 }))), "21 assets, over 20"],
  ["breadcrumbs not oldest first", (b) => b.errors[0].bc.reverse(), "not oldest first"],
  ["a fractional offset", (b) => (b.errors[0].bc[0].o = 5200.5), "errors[0].bc[0].o: not a whole number"],
  ["an offset of an hour", (b) => (b.errors[0].bc[0].o = 3_600_000), "errors[0].bc[0].o: 3600000 outside"],
  ["a level on a click", (b) => (b.errors[0].bc[1].lv = "info"), "errors[0].bc[1].lv: on a click breadcrumb"],
  ["a status on a console line", (b) => (b.errors[0].bc[3].sc = 200), "errors[0].bc[3].sc: on a console breadcrumb"],
  ["a fetch breadcrumb without its status", (b) => delete b.errors[0].bc[2].sc, "errors[0].bc[2].sc"],
  ["an empty breadcrumb message", (b) => (b.errors[0].bc[1].m = ""), "errors[0].bc[1].m: empty"],
  ["31 breadcrumbs", (b) => (b.errors[0].bc = Array.from({ length: 31 }, () => ({ k: "custom", o: 1, m: "x", lv: "info" }))), "31 breadcrumbs, over 30"],
  ["a span id of 15 digits", (b) => (b.views[0].t[0].s = "5f0e2c8b1a44000"), "views[0].t[0].s"],
  ["p: 2", (b) => (b.views[0].t[0].p = 2), "views[0].t[0].p"],
  ["a query in a span name", (b) => (b.views[0].t[0].n = "GET /api/orders/:id?x=1"), "query in a span name"],
  ["tr equal to the view's own id", (b) => (b.views[0].t[1].tr = ID.replace(/-/g, "")), "equals the view's own trace id"],
  ["a request span without its host", (b) => delete b.views[0].t[0].h, 'a request span without "h"'],
  ["51 request spans", (b) => (b.views[0].t = Array.from({ length: 51 }, () => valid().views[0].t[0])), "51 request spans, over 50"],
  // Custom spans are no part of `t`; the add-ons' spans are.
  ["a custom span in a view's t", (b) => b.views[0].t.push({ n: "checkout", s: "5f0e2c8b1a440009", so: 5, d: 9, p: 0 }), "custom spans go in the beacon's spans"],
  ["a span kind not in the list", (b) => (b.views[0].t[2].k = "scroll"), "views[0].t[2].k"],
  ["a propagated add-on span", (b) => (b.views[0].t[2].p = 1), "an add-on span is never propagated"],
  ["an add-on span with a method", (b) => (b.views[0].t[3].m = "GET"), "an add-on span carries only"],
  ["an add-on span with its trigger", (b) => (b.views[0].t[2].ui = "button#pay"), "views[0].t[2].ui"],
  ["21 click spans", (b) => (b.views[0].t = Array.from({ length: 21 }, () => valid().views[0].t[2])), "21 click spans, over 20"],
  ["11 long frames", (b) => (b.views[0].t = Array.from({ length: 11 }, () => valid().views[0].t[3])), "11 lf spans, over 10"],
  [
    "81 spans in a view",
    (b) => (b.views[0].t = [...Array.from({ length: 51 }, () => valid().views[0].t[0]), ...Array.from({ length: 30 }, () => valid().views[0].t[2])]),
    "81 spans, over 80",
  ],
  ["a beacon without spans", (b) => delete b.spans, 'missing "spans"'],
  ["a beacon without crashes", (b) => delete b.crashes, 'missing "crashes"'],
  ["51 custom spans", (b) => (b.spans = Array.from({ length: 51 }, (_, i) => ({ ...valid().spans[0], s: `5f0e2c8b1a44${String(i).padStart(4, "0")}` }))), "51 custom spans, over 50"],
  ["a custom span without its start time", (b) => delete b.spans[0].at, 'missing "at"'],
  ["a custom span without its route", (b) => delete b.spans[0].rt, 'missing "rt"'],
  ["a custom span without its view", (b) => delete b.spans[0].vid, 'missing "vid"'],
  ["a custom span name over 200", (b) => (b.spans[0].n = "x".repeat(201)), "spans[0].n: 201 chars, over 200"],
  ["an op over 64", (b) => (b.spans[0].op = "x".repeat(65)), "spans[0].op: 65 chars, over 64"],
  ["f: true", (b) => (b.spans[1].f = true), "spans[1].f"],
  ["a failure class on a span that did not fail", (b) => delete b.spans[1].f, "on a span that did not fail"],
  ["a parent id of 15 digits", (b) => (b.spans[1].pa = "5f0e2c8b1a44001"), "spans[1].pa"],
  ["a span as its own parent", (b) => (b.spans[1].pa = b.spans[1].s), "its own id"],
  ["two custom spans with one id", (b) => (b.spans[1].s = b.spans[0].s), "twice in the beacon"],
  ["11 span tags", (b) => (b.spans[0].tg = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`t${i}`, i]))), "11 tags, over 10"],
  ["a span tag that is an object", (b) => (b.spans[0].tg.cart = { size: 3 }), "spans[0].tg.cart"],
  ["a span tag that is null", (b) => (b.spans[0].tg.cart = null), "spans[0].tg.cart"],
  ["a span tag value over 128", (b) => (b.spans[0].tg.coupon = "x".repeat(129)), "129 chars, over 128"],
  ["a span tag key over 64", (b) => (b.spans[0].tg["x".repeat(65)] = 1), "is 65 chars, not 1-64"],
  ["empty span tags", (b) => (b.spans[0].tg = {}), "spans[0].tg: not a non-empty object"],
  ["21 crash entries", (b) => (b.crashes = Array.from({ length: 21 }, () => valid().crashes[0])), "21 crash entries, over 20"],
  ["a crash entry without its time", (b) => delete b.crashes[0].at, 'missing "at"'],
  ["a crash entry whose lid is no view id", (b) => (b.crashes[0].lid = "load-1"), "crashes[0].lid"],
  ["the same page load twice in a beacon", (b) => b.crashes.push(valid().crashes[0]), "twice in the beacon"],
  ["four causes", (b) => b.errors[0].cz.push({ cls: "Error", msg: "a" }, { cls: "Error", msg: "b" }), "4 causes, over 3"],
  ["a cause without its class", (b) => delete b.errors[0].cz[1].cls, 'missing "cls"'],
  ["a cause message over 512", (b) => (b.errors[0].cz[0].msg = "x".repeat(513)), "errors[0].cz[0].msg: 513 chars, over 512"],
  ["a cause stack over 2048", (b) => (b.errors[0].cz[0].st = "x".repeat(2049)), "errors[0].cz[0].st: 2049 chars, over 2048"],
  ["a cause with 11 frames", (b) => (b.errors[0].cz[0].fr = Array.from({ length: 11 }, () => valid().errors[0].cz[0].fr[0])), "11 frames, over 10"],
  ["an unmasked token in a cause's stack", (b) => (b.errors[0].cz[0].st = "Error\n    at https://x.test/a.js?token=zz:1:2"), '"token" not masked'],
  ["an unmasked token in an error's URL", (b) => (b.errors[0].url = "/orders/8812?token=abc"), '"token" not masked'],
  ["a full URL as an error's URL", (b) => (b.errors[0].url = "https://app.example.com/orders/1"), "errors[0].url"],
  ["a referrer with its query", (b) => (b.errors[0].ref = "https://www.google.com/search?q=x"), "errors[0].ref: query or fragment not stripped"],
  ["a same-origin referrer sent with its origin", (b) => (b.errors[0].ref = `${origin}/products`), "the page's own origin is sent as a path"],
  ["11 extra fields", (b) => (b.errors[0].ex = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`f${i}`, i]))), "11 fields, over 10"],
  ["an extra field that is an object", (b) => (b.errors[0].ex.config = { url: "/" }), "errors[0].ex.config"],
  ["an unmasked token in an extra field", (b) => (b.errors[0].ex.url = "https://api.test/me?token=abc"), '"token" not masked'],
  ["a debug id in upper case", (b) => (b.errors[0].fr[0].di = DEBUG_ID.toUpperCase()), "errors[0].fr[0].di"],
  ["a debug id that is no UUID", (b) => (b.errors[0].cz[0].fr[0].di = "abc"), "errors[0].cz[0].fr[0].di"],
  ["ec: 0", (b) => (b.views[0].ec = 0), "views[0].ec"],
  ["a fractional ld", (b) => (b.views[0].ld = 2310.4), "views[0].ld: not a whole number"],
  ["a vital that is not one", (b) => (b.views[0].vit.tbt = 5), 'unknown key "tbt"'],
  ["INP attribution without its phases", (b) => delete b.views[0].va.inp.pd, 'missing "pd"'],
  ["an interaction type not in the list", (b) => (b.views[0].va.inp.it = "touch"), "views[0].va.inp.it"],
  ["CLS attribution without its element", (b) => (b.views[0].va.cls = {}), 'missing "el"'],
  ["an LCP resource with its query", (b) => (b.views[0].va.lcp.u = "https://cdn.example.com/hero.avif?w=1"), "views[0].va.lcp.u: query"],
  ["a target over 200", (b) => (b.views[0].va.inp.el = "x".repeat(201)), "views[0].va.inp.el: 201 chars"],
  ["a view an hour in the future", (b) => (b.views[0].at = new Date(now + 3_600_000).toISOString()), "outside the API's window"],
  ["a date that is not ISO", (b) => (b.errors[0].at = String(now)), "errors[0].at"],
  ["handled as a string", (b) => (b.errors[0].h = "false"), "errors[0].h"],
  ["11 tags", (b) => (b.errors[0].tg = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`t${i}`, "x"]))), "11 tags, over 10"],
  ["a tag value over 128", (b) => (b.errors[0].tg.feature = "x".repeat(129)), "129 chars, over 128"],
  ["a frame column of 0", (b) => (b.errors[0].fr[0].c = 0), "errors[0].fr[0].c"],
  ["a frame without its function", (b) => delete b.errors[0].fr[0].fn, 'missing "fn"'],
  ["an empty beacon", (b) => ((b.views = []), (b.errors = []), (b.spans = []), (b.crashes = [])), "carries nothing"],
];

describe("the validator", () => {
  it("accepts a beacon written from the contract's examples", () => {
    expect(validateBeacon(valid(), ctx)).toEqual([]);
  });

  it("accepts a beacon that carries only custom spans, or only a crash entry", () => {
    expect(validateBeacon({ ...valid(), views: [], errors: [], crashes: [] }, ctx)).toEqual([]);
    expect(validateBeacon({ ...valid(), views: [], errors: [], spans: [] }, ctx)).toEqual([]);
  });

  it.each(breaks)("refuses %s", (_, edit, expected) => {
    const beacon = valid();
    edit(beacon);
    const problems = validateBeacon(beacon, ctx);
    expect(problems.some((p) => p.includes(expected)), `expected a problem with "${expected}", got:\n${problems.join("\n")}`).toBe(true);
  });

  it("accepts an OpenTelemetry trace id as a view id only when told to", () => {
    const beacon = valid();
    beacon.views[0].id = "4bf92f3577b34da6a3ce929d0e0e4736";
    beacon.views[0].t.splice(1, 1);
    expect(validateBeacon(beacon, ctx)).toEqual([expect.stringContaining("views[0].id")]);
    expect(validateBeacon(beacon, { ...ctx, allowOtelIds: true })).toEqual([]);
  });
});
