/**
 * A beacon checked against the wire format the SDK and the API share: views
 * with their vitals, requests, attribution (`va`) and assets (`a`), errors
 * with their breadcrumbs (`bc`), causes (`cz`), `url`, `ref`, `ex` and
 * frames' `di`, a view's error count (`ec`), the beacon's own `spans`
 * (custom spans) and `crashes`, and the add-ons' spans in a view's `t`
 * (`k`). Written from that contract, not from the API's parser, and stricter
 * than that parser, which cuts and drops rather than refuses: here every
 * excess is a violation the SDK must not commit.
 *
 * - Only the contract's short keys; any other key is reported.
 * - Required fields, types, enums and caps. Where the contract names no cap
 *   the API's storage cap stands in (marked "API").
 * - Milliseconds are whole numbers in [0, 1 h) - the API drops an offset or a
 *   duration outside that range.
 * - View ids are UUIDv7 (32 hex only when a test lets OpenTelemetry ids in).
 * - Timestamps sit within the API's window around the server's clock.
 * - URLs: a page URL is a path, a resource is a path on the page's origin or
 *   origin + path elsewhere, never with a query; and wherever a URL can
 *   appear, the values of credential-named parameters are masked.
 */

export interface ValidationContext {
  /** The page's origin: resources on it are sent as a path. */
  pageOrigin: string;
  /** The collector's clock (with any skew it pretends to have), epoch ms. */
  serverNow: number;
  /** Accept 32-hex view ids, adopted from an active OpenTelemetry span. */
  allowOtelIds?: boolean;
}

export const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX32 = /^(?!0{32})[0-9a-f]{32}$/;
const SPAN_ID = /^(?!0{16})[0-9a-f]{16}$/;
/** A debug id as `observe-browser sourcemaps inject` writes it: a lowercase UUID. */
const DEBUG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HOUR = 3_600_000;
/** The API keeps client times within a day before and ten minutes after its own clock. */
const PAST = 24 * HOUR;
const FUTURE = 10 * 60_000;
export const MASKED = "%5BREDACTED%5D";
/**
 * Parameter names that always name a credential: their values must be
 * masked wherever a URL is sent. Exact names only, so nothing ordinary is
 * held to it.
 */
const SENSITIVE = new Set(
  "token access_token refresh_token id_token password passwd pwd secret client_secret api_key apikey code state sig signature key auth jwt sessionid session_id jsessionid credentials".split(
    " ",
  ),
);

const NAV = ["load", "push", "replace", "back", "reload"];
const VITALS = ["lcp", "inp", "cls", "fcp", "ttfb"];
const KINDS = ["click", "nav", "fetch", "console", "custom"];
const LEVELS = ["log", "info", "warn", "error"];
const ASSET_KINDS = ["script", "css", "img", "font", "media", "other"];
/** The add-ons' spans in a view's `t`, and how many of each a view sends at most. */
const SPAN_KINDS: Record<string, number> = { click: 20, lf: 10 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v == "object" && v !== null && !Array.isArray(v);

export function validateBeacon(body: unknown, ctx: ValidationContext): string[] {
  const problems: string[] = [];
  const bad = (path: string, what: string): void => void problems.push(`${path}: ${what}`);

  function keys(path: string, o: Obj, allowed: string[], required: string[] = []): void {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(path, `unknown key "${k}"`);
    for (const k of required) if (!(k in o)) bad(path, `missing "${k}"`);
  }
  function str(path: string, v: unknown, max: number, opts: { min?: number; pattern?: RegExp } = {}): v is string {
    if (typeof v != "string") return bad(path, `not a string (${JSON.stringify(v)})`), false;
    if (v.length < (opts.min ?? 1)) return bad(path, "empty"), false;
    if (v.length > max) return bad(path, `${v.length} chars, over ${max}`), false;
    if (opts.pattern && !opts.pattern.test(v)) return bad(path, `${JSON.stringify(v.slice(0, 80))} does not match ${opts.pattern}`), false;
    return true;
  }
  function int(path: string, v: unknown, min: number, max: number): v is number {
    if (typeof v != "number" || !Number.isInteger(v)) return bad(path, `not a whole number (${JSON.stringify(v)})`), false;
    if (v < min || v >= max) return bad(path, `${v} outside [${min}, ${max})`), false;
    return true;
  }
  const ms = (path: string, v: unknown) => int(path, v, 0, HOUR);
  function oneOf(path: string, v: unknown, values: string[]): boolean {
    if (typeof v != "string" || !values.includes(v)) return bad(path, `${JSON.stringify(v)} not one of ${values.join("|")}`), false;
    return true;
  }
  function time(path: string, v: unknown): void {
    if (!str(path, v, 24, { pattern: ISO })) return;
    const at = Date.parse(v);
    if (!(at >= ctx.serverNow - PAST && at <= ctx.serverNow + FUTURE)) {
      bad(path, `${v} outside the API's window around ${new Date(ctx.serverNow).toISOString()}`);
    }
  }
  function id(path: string, v: unknown): void {
    if (typeof v == "string" && (UUIDV7.test(v) || (ctx.allowOtelIds && HEX32.test(v)))) return;
    bad(path, `${JSON.stringify(v)} is not a UUIDv7${ctx.allowOtelIds ? " or 32 hex" : ""}`);
  }
  /** Every `name=value` in a text whose name is a credential carries the mask. */
  function masked(path: string, text: string): void {
    for (const m of text.matchAll(/[?&;#]([^=&#?;\s"'()]+)=([^&#?;\s"'()]*)/g)) {
      let name = m[1];
      try {
        name = decodeURIComponent(name);
      } catch {
        // As it is.
      }
      if (SENSITIVE.has(name.toLowerCase()) && !m[2].startsWith(MASKED)) {
        bad(path, `"${name}" not masked in ${JSON.stringify(text.slice(Math.max(0, m.index! - 40), m.index! + 60))}`);
      }
    }
  }
  /** A resource: a path on the page's origin, origin + path elsewhere, no query or fragment. */
  function resource(path: string, v: unknown, max = 512): void {
    if (!str(path, v, max)) return;
    if (/[?#]/.test(v)) bad(path, `query or fragment not stripped: ${v}`);
    if (v.startsWith("/")) {
      if (v.startsWith("//")) bad(path, `protocol-relative: ${v}`);
      return;
    }
    const m = /^(https?:\/\/[^/]+)\//.exec(v);
    if (!m) return void bad(path, `neither a path nor origin + path: ${v}`);
    if (m[1] == ctx.pageOrigin) bad(path, `the page's own origin is sent as a path, not ${v}`);
  }

  /**
   * Tags and extra data: ≤ 10 entries, keys of 1-64 characters, values a
   * string ≤ 128, a finite number or a boolean; `mask` holds the strings to
   * the URL masking.
   */
  function values(path: string, o: unknown, what: string, mask: boolean): void {
    if (!isObj(o) || !Object.keys(o).length) return bad(path, "not a non-empty object");
    const entries = Object.entries(o);
    if (entries.length > 10) bad(path, `${entries.length} ${what}, over 10`);
    for (const [k, x] of entries) {
      const at = `${path}.${k.slice(0, 20)}`;
      if (k.length < 1 || k.length > 64) bad(path, `key "${k.slice(0, 80)}" is ${k.length} chars, not 1-64`);
      if (typeof x == "string") {
        if (str(at, x, 128, { min: 0 }) && mask) masked(at, x);
      } else if (!(typeof x == "boolean" || (typeof x == "number" && Number.isFinite(x)))) {
        bad(at, `${JSON.stringify(x)}: not a string, a finite number or a boolean`);
      }
    }
  }
  /** Stack frames, at most `max`. */
  function frames(path: string, fr: unknown, max: number): void {
    if (!Array.isArray(fr) || !fr.length) return bad(path, "not a non-empty array");
    if (fr.length > max) bad(path, `${fr.length} frames, over ${max}`);
    fr.forEach((f: unknown, j: number) => {
      const fat = `${path}[${j}]`;
      if (!isObj(f)) return bad(fat, "not an object");
      keys(fat, f, ["fn", "u", "l", "c", "di"], ["fn", "u", "l", "c"]);
      str(`${fat}.fn`, f.fn, 200); // API cap
      if (str(`${fat}.u`, f.u, 1024)) masked(`${fat}.u`, f.u); // API cap
      int(`${fat}.l`, f.l, 1, 2 ** 31);
      int(`${fat}.c`, f.c, 1, 2 ** 31);
      if ("di" in f) str(`${fat}.di`, f.di, 36, { pattern: DEBUG_ID });
    });
  }

  if (!isObj(body)) return ["beacon: not a JSON object"];
  keys(
    "beacon",
    body,
    ["v", "sdk", "rel", "env", "sid", "uid", "sr", "ua", "views", "errors", "spans", "crashes"],
    // The SDK always sends `spans` and `crashes`, possibly empty.
    ["v", "sdk", "sid", "sr", "ua", "views", "errors", "spans", "crashes"],
  );
  if (body.v !== 1) bad("v", `${JSON.stringify(body.v)}, not 1`);
  if ("sdk" in body) str("sdk", body.sdk, 32, { pattern: /^\d+\.\d+\.\d+/ });
  if ("rel" in body) str("rel", body.rel, 64);
  if ("env" in body) str("env", body.env, 32);
  if ("sid" in body) str("sid", body.sid, 32, { pattern: /^[\w-]+$/ });
  if ("uid" in body) str("uid", body.uid, 128);
  if ("sr" in body && !(typeof body.sr == "number" && body.sr > 0 && body.sr <= 1)) bad("sr", `${JSON.stringify(body.sr)} not in (0, 1]`);
  if (isObj(body.ua)) {
    keys("ua", body.ua, ["b", "bv", "os", "dc"], ["b", "bv", "os", "dc"]);
    str("ua.b", body.ua.b, 24);
    str("ua.bv", body.ua.bv, 12, { min: 0, pattern: /^\d*$/ });
    str("ua.os", body.ua.os, 32);
    oneOf("ua.dc", body.ua.dc, ["desktop", "mobile", "tablet"]);
  } else if ("ua" in body) bad("ua", "not an object");

  const list = (k: string): unknown[] => (Array.isArray(body[k]) ? (body[k] as unknown[]) : k in body ? (bad(k, "not an array"), []) : []);
  const views = list("views");
  const errors = list("errors");
  const spans = list("spans");
  const crashes = list("crashes");
  if (views.length > 20) bad("views", `${views.length} views, over 20`);
  if (errors.length > 20) bad("errors", `${errors.length} errors, over 20`);
  if (spans.length > 50) bad("spans", `${spans.length} custom spans, over 50`);
  if (crashes.length > 20) bad("crashes", `${crashes.length} crash entries, over 20`);
  if (!views.length && !errors.length && !spans.length && !crashes.length) bad("beacon", "carries nothing");

  views.forEach((v: unknown, i: number) => {
    const at = `views[${i}]`;
    if (!isObj(v)) return bad(at, "not an object");
    keys(at, v, ["id", "rt", "url", "nav", "at", "vit", "ld", "fm", "t", "ec", "va", "a"], ["id", "rt", "url", "nav", "at"]);
    id(`${at}.id`, v.id);
    str(`${at}.rt`, v.rt, 200, { pattern: /^\// }); // API cap
    if (str(`${at}.url`, v.url, 512, { pattern: /^\/(?!\/)/ })) masked(`${at}.url`, v.url);
    oneOf(`${at}.nav`, v.nav, NAV);
    time(`${at}.at`, v.at);
    if ("vit" in v) {
      if (!isObj(v.vit)) bad(`${at}.vit`, "not an object");
      else {
        keys(`${at}.vit`, v.vit, VITALS);
        for (const [k, x] of Object.entries(v.vit)) {
          if (k == "cls") {
            if (!(typeof x == "number" && x >= 0 && x < 100)) bad(`${at}.vit.cls`, `${JSON.stringify(x)} not in [0, 100)`);
          } else int(`${at}.vit.${k}`, x, 0, 600_000);
        }
      }
    }
    if ("ld" in v) ms(`${at}.ld`, v.ld);
    if ("fm" in v) ms(`${at}.fm`, v.fm);
    if ("ec" in v) int(`${at}.ec`, v.ec, 1, 10_000);
    if ("t" in v) {
      if (!Array.isArray(v.t) || !v.t.length) bad(`${at}.t`, "not a non-empty array");
      else {
        // Up to 50 requests, plus the add-ons' spans: 80 in all.
        if (v.t.length > 80) bad(`${at}.t`, `${v.t.length} spans, over 80`);
        const requests = v.t.filter((s: unknown) => isObj(s) && !("k" in s)).length;
        if (requests > 50) bad(`${at}.t`, `${requests} request spans, over 50`);
        for (const [k, max] of Object.entries(SPAN_KINDS)) {
          const n = v.t.filter((s: unknown) => isObj(s) && s.k === k).length;
          if (n > max) bad(`${at}.t`, `${n} ${k} spans, over ${max}`);
        }
        v.t.forEach((s: unknown, j: number) => span(`${at}.t[${j}]`, s, v.id));
      }
    }
    if ("va" in v) attribution(`${at}.va`, v.va);
    if ("a" in v) {
      if (!Array.isArray(v.a) || !v.a.length) bad(`${at}.a`, "not a non-empty array");
      else {
        if (v.a.length > 20) bad(`${at}.a`, `${v.a.length} assets, over 20`);
        v.a.forEach((a: unknown, j: number) => asset(`${at}.a[${j}]`, a));
      }
    }
  });

  function span(at: string, s: unknown, viewId: unknown): void {
    if (!isObj(s)) return bad(at, "not an object");
    keys(at, s, ["n", "s", "so", "d", "sc", "m", "h", "p", "tr", "ui", "k"], ["n", "s", "so", "d", "p"]);
    str(`${at}.n`, s.n, 200); // API cap
    str(`${at}.s`, s.s, 16, { pattern: SPAN_ID });
    ms(`${at}.so`, s.so);
    ms(`${at}.d`, s.d);
    if (s.p !== 0 && s.p !== 1) bad(`${at}.p`, `${JSON.stringify(s.p)}, not 0 or 1`);
    const request = "m" in s || "h" in s || "sc" in s;
    if ("k" in s) {
      // An add-on's click or long frame: n, s, so, d, k and p: 0 only.
      oneOf(`${at}.k`, s.k, Object.keys(SPAN_KINDS));
      if (s.p !== 0) bad(`${at}.p`, "an add-on span is never propagated");
      for (const k of ["m", "h", "sc", "tr", "ui"]) if (k in s) bad(`${at}.${k}`, "an add-on span carries only n, s, so, d, k and p");
      return;
    }
    if (!request) {
      // Custom spans travel in the beacon's own `spans`.
      return bad(at, "neither a request (m, h, sc) nor an add-on's span (k): custom spans go in the beacon's spans");
    }
    for (const k of ["m", "h", "sc"]) if (!(k in s)) bad(at, `a request span without "${k}"`);
    if (str(`${at}.m`, s.m, 10, { pattern: /^[A-Z]+$/ }) && typeof s.n == "string") {
      if (!s.n.startsWith(`${s.m} /`)) bad(`${at}.n`, `"${s.n}" is not "${s.m} <path>"`);
      if (/[?#]/.test(s.n)) bad(`${at}.n`, `query in a span name: ${s.n}`);
    }
    str(`${at}.h`, s.h, 253, { pattern: /^[^/\s?#]+$/ });
    // The element of the click or key press that started it: named as click
    // breadcrumbs name elements, so no text and no values.
    if ("ui" in s) str(`${at}.ui`, s.ui, 200);
    int(`${at}.sc`, s.sc, 0, 1000);
    if ("tr" in s) {
      if (str(`${at}.tr`, s.tr, 32, { pattern: HEX32 }) && typeof viewId == "string" && s.tr == viewId.replace(/-/g, "")) {
        bad(`${at}.tr`, "equals the view's own trace id: it is sent only when they differ");
      }
      if (s.p !== 1) bad(`${at}.tr`, "on a span whose request carried no traceparent");
    }
  }

  function attribution(at: string, va: unknown): void {
    if (!isObj(va) || !Object.keys(va).length) return bad(at, "not a non-empty object");
    keys(at, va, ["inp", "lcp", "cls"]);
    if ("inp" in va) {
      const p = va.inp;
      if (!isObj(p)) bad(`${at}.inp`, "not an object");
      else {
        keys(`${at}.inp`, p, ["el", "it", "id", "pd", "pr", "sc"], ["id", "pd", "pr"]);
        if ("el" in p) str(`${at}.inp.el`, p.el, 200);
        if ("it" in p) oneOf(`${at}.inp.it`, p.it, ["pointer", "keyboard"]);
        for (const k of ["id", "pd", "pr"]) if (k in p) ms(`${at}.inp.${k}`, p[k]);
        if ("sc" in p) {
          if (!isObj(p.sc)) bad(`${at}.inp.sc`, "not an object");
          else {
            keys(`${at}.inp.sc`, p.sc, ["u", "f", "d"], ["d"]);
            if ("u" in p.sc) resource(`${at}.inp.sc.u`, p.sc.u);
            if ("f" in p.sc && str(`${at}.inp.sc.f`, p.sc.f, 128)) masked(`${at}.inp.sc.f`, p.sc.f);
            if ("d" in p.sc) ms(`${at}.inp.sc.d`, p.sc.d);
          }
        }
      }
    }
    if ("lcp" in va) {
      const p = va.lcp;
      if (!isObj(p)) bad(`${at}.lcp`, "not an object");
      else {
        keys(`${at}.lcp`, p, ["el", "u", "ttfb", "rld", "rlt", "erd"], ["ttfb", "rld", "rlt", "erd"]);
        if ("el" in p) str(`${at}.lcp.el`, p.el, 200);
        if ("u" in p) resource(`${at}.lcp.u`, p.u);
        for (const k of ["ttfb", "rld", "rlt", "erd"]) if (k in p) ms(`${at}.lcp.${k}`, p[k]);
      }
    }
    if ("cls" in va) {
      const p = va.cls;
      if (!isObj(p)) bad(`${at}.cls`, "not an object");
      else {
        keys(`${at}.cls`, p, ["el"], ["el"]);
        str(`${at}.cls.el`, p.el, 200);
      }
    }
  }

  function asset(at: string, a: unknown): void {
    if (!isObj(a)) return bad(at, "not an object");
    keys(at, a, ["n", "k", "so", "d", "sz", "rb"], ["n", "k", "so", "d"]);
    resource(`${at}.n`, a.n);
    oneOf(`${at}.k`, a.k, ASSET_KINDS);
    ms(`${at}.so`, a.so);
    ms(`${at}.d`, a.d);
    if ("sz" in a) int(`${at}.sz`, a.sz, 1, 2 ** 31);
    if ("rb" in a && a.rb !== 1) bad(`${at}.rb`, `${JSON.stringify(a.rb)}: sent as 1 or left out`);
  }

  const spanIds = new Set<unknown>();
  spans.forEach((s: unknown, i: number) => {
    const at = `spans[${i}]`;
    if (!isObj(s)) return bad(at, "not an object");
    keys(at, s, ["vid", "s", "pa", "n", "op", "at", "rt", "so", "d", "f", "fc", "tg"], ["vid", "s", "n", "at", "rt", "so", "d"]);
    id(`${at}.vid`, s.vid);
    if (str(`${at}.s`, s.s, 16, { pattern: SPAN_ID })) {
      if (spanIds.has(s.s)) bad(`${at}.s`, `${s.s} twice in the beacon`);
      spanIds.add(s.s);
    }
    if ("pa" in s && str(`${at}.pa`, s.pa, 16, { pattern: SPAN_ID }) && s.pa === s.s) bad(`${at}.pa`, "its own id");
    str(`${at}.n`, s.n, 200);
    if ("op" in s) str(`${at}.op`, s.op, 64);
    time(`${at}.at`, s.at);
    str(`${at}.rt`, s.rt, 200, { pattern: /^\// }); // API cap
    ms(`${at}.so`, s.so);
    ms(`${at}.d`, s.d);
    if ("f" in s && s.f !== 1) bad(`${at}.f`, `${JSON.stringify(s.f)}: sent as 1 or left out`);
    if ("fc" in s) {
      str(`${at}.fc`, s.fc, 128); // API cap
      if (s.f !== 1) bad(`${at}.fc`, "on a span that did not fail");
    }
    if ("tg" in s) values(`${at}.tg`, s.tg, "tags", false);
  });

  const lids = new Set<unknown>();
  crashes.forEach((c: unknown, i: number) => {
    const at = `crashes[${i}]`;
    if (!isObj(c)) return bad(at, "not an object");
    keys(at, c, ["lid", "at"], ["lid", "at"]);
    id(`${at}.lid`, c.lid);
    if (lids.has(c.lid)) bad(`${at}.lid`, `${c.lid} twice in the beacon`);
    lids.add(c.lid);
    time(`${at}.at`, c.at);
  });

  errors.forEach((e: unknown, i: number) => {
    const at = `errors[${i}]`;
    if (!isObj(e)) return bad(at, "not an object");
    keys(at, e, ["vid", "cls", "msg", "st", "fr", "h", "at", "rt", "tg", "bc", "cz", "url", "ref", "ex"], ["cls", "msg", "h", "at"]);
    if ("vid" in e) id(`${at}.vid`, e.vid);
    str(`${at}.cls`, e.cls, 200); // API cap
    if (str(`${at}.msg`, e.msg, 1024, { min: 0 })) masked(`${at}.msg`, e.msg);
    if ("st" in e && str(`${at}.st`, e.st, 16 * 1024)) masked(`${at}.st`, e.st);
    if (typeof e.h != "boolean") bad(`${at}.h`, `${JSON.stringify(e.h)}, not a boolean`);
    time(`${at}.at`, e.at);
    if ("rt" in e) str(`${at}.rt`, e.rt, 200, { pattern: /^\// }); // API cap
    if ("fr" in e) frames(`${at}.fr`, e.fr, 30);
    // The page's URL (a path, as a view's), the referrer (as a resource), the cause chain, extra data.
    if ("url" in e && str(`${at}.url`, e.url, 512, { pattern: /^\/(?!\/)/ })) masked(`${at}.url`, e.url);
    if ("ref" in e) resource(`${at}.ref`, e.ref);
    if ("cz" in e) {
      if (!Array.isArray(e.cz) || !e.cz.length) bad(`${at}.cz`, "not a non-empty array");
      else {
        if (e.cz.length > 3) bad(`${at}.cz`, `${e.cz.length} causes, over 3`);
        e.cz.forEach((c: unknown, j: number) => {
          const cat = `${at}.cz[${j}]`;
          if (!isObj(c)) return bad(cat, "not an object");
          keys(cat, c, ["cls", "msg", "st", "fr"], ["cls", "msg"]);
          str(`${cat}.cls`, c.cls, 128);
          if (str(`${cat}.msg`, c.msg, 512, { min: 0 })) masked(`${cat}.msg`, c.msg);
          if ("st" in c && str(`${cat}.st`, c.st, 2048)) masked(`${cat}.st`, c.st);
          if ("fr" in c) frames(`${cat}.fr`, c.fr, 10);
        });
      }
    }
    if ("ex" in e) values(`${at}.ex`, e.ex, "fields", true);
    if ("tg" in e) {
      if (!isObj(e.tg)) bad(`${at}.tg`, "not an object");
      else {
        const entries = Object.entries(e.tg);
        if (entries.length > 10) bad(`${at}.tg`, `${entries.length} tags, over 10`);
        for (const [k, x] of entries) {
          if (k.length < 1 || k.length > 64) bad(`${at}.tg`, `key "${k.slice(0, 80)}" is ${k.length} chars, not 1-64`);
          str(`${at}.tg.${k.slice(0, 20)}`, x, 128, { min: 0 });
        }
      }
    }
    if ("bc" in e) {
      if (!Array.isArray(e.bc) || !e.bc.length) bad(`${at}.bc`, "not a non-empty array");
      else {
        if (e.bc.length > 30) bad(`${at}.bc`, `${e.bc.length} breadcrumbs, over 30`);
        let last = Infinity;
        e.bc.forEach((b: unknown, j: number) => {
          const bat = `${at}.bc[${j}]`;
          if (!isObj(b)) return bad(bat, "not an object");
          keys(bat, b, ["k", "o", "m", "sc", "d", "lv"], ["k", "o", "m"]);
          oneOf(`${bat}.k`, b.k, KINDS);
          if (ms(`${bat}.o`, b.o)) {
            if ((b.o as number) > last) bad(`${bat}.o`, `${b.o} ms before the error, after one ${last} ms before it: not oldest first`);
            last = b.o as number;
          }
          if (str(`${bat}.m`, b.m, 200)) masked(`${bat}.m`, b.m);
          if (b.k == "fetch") {
            int(`${bat}.sc`, b.sc, 0, 1000);
            ms(`${bat}.d`, b.d);
          } else for (const k of ["sc", "d"]) if (k in b) bad(`${bat}.${k}`, `on a ${b.k} breadcrumb`);
          if (b.k == "console" || b.k == "custom") oneOf(`${bat}.lv`, b.lv, LEVELS);
          else if ("lv" in b) bad(`${bat}.lv`, `on a ${b.k} breadcrumb`);
        });
      }
    }
  });
  return problems;
}
