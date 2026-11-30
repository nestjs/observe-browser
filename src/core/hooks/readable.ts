/**
 * What the hooks see. On the wire every key is one to four letters, so a
 * beacon stays small; `beforeSend`, `beforeSendSpan` and `beforeBreadcrumb`
 * are shown the same data under readable names (`ObserveViewData`,
 * `ObserveErrorData`, …, in types/events.ts) and what they return is turned back.
 * A key with no entry here is the same on both sides (`id`, `url`, `op`),
 * and so is anything a hook adds.
 *
 * Only the keys are renamed, never the values, and only where a table says
 * so: `tags`, `extra` and `vitals` hold the application's own keys.
 */
type Names = { [wire: string]: string | [string, Names] };

const FRAME: Names = {
  fn: "function",
  u: "url",
  l: "line",
  c: "column",
  di: "debugId",
};

/** A breadcrumb: as `beforeBreadcrumb` sees one, and on an error (where it has `msAgo` too). */
export const CRUMB: Names = {
  k: "type",
  o: "msAgo",
  m: "message",
  sc: "status",
  d: "duration",
  lv: "level",
};

const CAUSE: Names = {
  cls: "name",
  msg: "message",
  st: "stack",
  fr: ["frames", FRAME],
};

const REQUEST: Names = {
  n: "name",
  s: "spanId",
  so: "startOffset",
  d: "duration",
  sc: "status",
  m: "method",
  h: "host",
  p: "propagated",
  tr: "traceId",
  ui: "element",
  k: "kind",
};

const ASSET: Names = {
  n: "url",
  k: "kind",
  so: "startOffset",
  d: "duration",
  sz: "size",
  rb: "renderBlocking",
};

const ATTRIBUTION: Names = {
  inp: [
    "inp",
    {
      el: "element",
      it: "interactionType",
      id: "inputDelay",
      pd: "processingDuration",
      pr: "presentationDelay",
      sc: ["script", { u: "url", f: "function", d: "duration" }],
    },
  ],
  lcp: [
    "lcp",
    {
      el: "element",
      u: "url",
      ttfb: "timeToFirstByte",
      rld: "resourceLoadDelay",
      rlt: "resourceLoadDuration",
      erd: "elementRenderDelay",
    },
  ],
  cls: ["cls", { el: "element" }],
};

export const VIEW: Names = {
  rt: "route",
  nav: "navigation",
  at: "startedAt",
  vit: "vitals",
  ld: "loadTime",
  fm: "requestTime",
  t: ["requests", REQUEST],
  ec: "errorCount",
  va: ["attribution", ATTRIBUTION],
  a: ["assets", ASSET],
};

export const ERROR: Names = {
  vid: "viewId",
  cls: "name",
  msg: "message",
  st: "stack",
  fr: ["frames", FRAME],
  h: "handled",
  at: "timestamp",
  rt: "route",
  tg: "tags",
  bc: ["breadcrumbs", CRUMB],
  cz: ["causes", CAUSE],
  ref: "referrer",
  ex: "extra",
};

export const SPAN: Names = {
  vid: "viewId",
  s: "spanId",
  pa: "parentId",
  n: "name",
  at: "startedAt",
  rt: "route",
  so: "startOffset",
  d: "duration",
  f: "failed",
  fc: "errorName",
  tg: "tags",
};

/** `names` the other way round: readable name to wire key, tables nested as they were. */
const inverse = (names: Names): Names => {
  const out: Names = {};

  for (const wire of Object.keys(names)) {
    const entry = names[wire];

    if (typeof entry == "string") out[entry] = wire;
    else out[entry[0]] = [wire, entry[1]];
  }

  return out;
};

/**
 * `x` with its keys renamed by `names`: wire to readable, or back. Arrays
 * are renamed item by item; anything that is not an object comes back as it
 * is, so a hook's `null` stays a `null`.
 */
export function named(x: any, names: Names, back?: boolean): any {
  if (Array.isArray(x)) return x.map((item) => named(item, names, back));
  if (!x || typeof x != "object") return x;

  const table = back ? inverse(names) : names;
  const out: any = {};

  for (const key of Object.keys(x)) {
    // Own entries only: a key called `constructor` is not one of the table's.
    const entry = Object.prototype.hasOwnProperty.call(table, key)
      ? table[key]
      : undefined;

    if (typeof entry == "string") out[entry] = x[key];
    else if (entry) out[entry[0]] = named(x[key], entry[1], back);
    else out[key] = x[key];
  }

  return out;
}
