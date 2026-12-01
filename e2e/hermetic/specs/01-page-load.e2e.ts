/**
 * 1. Page load: the load view a page sends when the visitor leaves it.
 *
 * Every value is checked against what the browser itself reports - its
 * navigation, paint, LCP, layout-shift, event and resource entries - and a
 * vital or an attribution is required exactly where the engine has the API
 * behind it (CAPS), and must be absent where it has not.
 */
import { expect, it } from "vitest";
import { CANARY, forEachBrowser, mintedAt, scriptOf, SDK_VERSION, start } from "../harness/fixture";
import { entry, facts, idle } from "../harness/page";
import { MASKED, UUIDV7 } from "../harness/validate";

forEachBrowser("page load", (b) => {
  it("sends the load view: its id, route, vitals, load time, assets and attribution", async () => {
    const t = await start(b);
    const before = Date.now();
    await t.open(`/shop/products/12345?ref=mail&token=${CANARY}`);
    const after = Date.now();
    // The banner has shifted the page, the hero has painted: then a real click.
    await t.page.waitForSelector("#promo");
    if (b.caps.lcp) await entry(t.page, "largest-contentful-paint", `e.element && e.element.id == "hero"`);
    if (b.caps.cls) await entry(t.page, "layout-shift", "!e.hadRecentInput");
    await t.tap("slow");
    if (b.caps.inp) await entry(t.page, "event", "e.interactionId > 0 && e.duration >= 100");
    await idle(t.page);
    const traceId = await t.traceId();
    const seen = await facts(t.page);
    await t.leave();

    const view = await t.collector.waitFor("the load view", () => t.collector.views().find((v) => v.nav === "load"));
    // The envelope: the package's version, the app's release and environment,
    // and the browser as its user agent names it - never the string itself.
    const [beacon] = t.collector.accepted();
    expect(beacon).toMatchObject({ v: 1, sdk: SDK_VERSION, rel: "e2e-1", env: "e2e", sr: 1 });
    // Playwright's WebKit says it is Safari on a Mac wherever it runs: on a Linux runner too.
    const os = b.name === "webkit" ? "macOS" : { darwin: "macOS", linux: "Linux", win32: "Windows" }[process.platform as string];
    expect(beacon.ua).toEqual({ b: { chrome: "Chrome", firefox: "Firefox", webkit: "Safari" }[b.name], bv: expect.stringMatching(/^\d+$/), os, dc: "desktop" });
    expect(beacon.sid).toMatch(/^s_[0-9A-Za-z]{16}$/);
    expect(view.id).toBe(traceId);
    expect(view.id).toMatch(UUIDV7);
    expect(mintedAt(view.id)).toBeGreaterThanOrEqual(before - 1000);
    expect(mintedAt(view.id)).toBeLessThanOrEqual(after);
    expect(Date.parse(view.at)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(view.at)).toBeLessThanOrEqual(after);
    // The view starts at the document's time origin, on the clock as the
    // collector's replies corrected it. Within 4 ms: Firefox clamps
    // Date.now(), performance.now() and timeOrigin to 1 ms, with jitter, and
    // the start is read from all three. The app's init comes far later.
    const off = (await t.session())?.off ?? 0;
    expect(Math.abs(Date.parse(view.at) - (seen.timeOrigin + off))).toBeLessThanOrEqual(4);
    expect(view.rt).toBe("/shop/products/:id");
    expect(view.url).toBe(`/shop/products/12345?ref=mail&token=${MASKED}`);
    expect(view.ld).toBe(Math.round(seen.nav.loadEventEnd));

    // Vitals: TTFB and FCP everywhere; LCP, INP and CLS where the engine measures them.
    const vit = view.vit || {};
    // TTFB as web-vitals reads it: a `responseStart` of 0 (a local response
    // under a millisecond, at Firefox's timer precision) is one it ignores,
    // as it ignores any it cannot trust.
    if (seen.nav.responseStart > 0) expect(vit.ttfb).toBe(Math.round(seen.nav.responseStart - seen.nav.activationStart));
    else expect(vit).not.toHaveProperty("ttfb");
    expect(vit.fcp).toBe(Math.round(seen.fcp!));
    if (b.caps.lcp) expect(vit.lcp).toBe(Math.round(seen.lcp[seen.lcp.length - 1].startTime));
    else expect(vit).not.toHaveProperty("lcp");
    if (b.caps.inp) expect(vit.inp).toBeGreaterThanOrEqual(150);
    else expect(vit).not.toHaveProperty("inp");
    if (b.caps.cls) {
      const cls = seen.shifts.filter((s) => !s.hadRecentInput).reduce((sum, s) => sum + s.value, 0);
      expect(vit.cls).toBeCloseTo(cls, 3);
      expect(vit.cls).toBeGreaterThan(0);
    } else expect(vit).not.toHaveProperty("cls");

    // The start-up call is a span of the view, never one of its assets.
    expect(view.t).toEqual([
      expect.objectContaining({ n: "GET /api/boot", m: "GET", sc: 200, p: 1, h: new URL(t.origin).host }),
    ]);
    expect(view.t![0].d).toBeGreaterThanOrEqual(80);

    // Assets, each as the browser timed it.
    const assets = view.a || [];
    expect(assets.map((a) => a.so)).toEqual([...assets.map((a) => a.so)].sort((x, y) => x - y));
    const timing = (path: string) => seen.resources.find((r) => r.name.includes(path))!;
    const expectAsset = (path: string, n: string, k: string) => {
      const r = timing(path);
      const a = assets.find((x) => x.n === n);
      expect(a, `asset ${n} in ${JSON.stringify(assets)}`).toBeDefined();
      expect(a!.k).toBe(k);
      expect(a!.so).toBe(Math.round(r.startTime));
      expect(a!.d).toBe(Math.round(r.responseEnd - r.startTime));
      if (r.transferSize > 0) expect(a!.sz).toBe(r.transferSize);
      else expect(a).not.toHaveProperty("sz");
      if (b.caps.renderBlocking) expect(a!.rb).toBe(r.renderBlockingStatus === "blocking" ? 1 : undefined);
      else expect(a).not.toHaveProperty("rb");
      return a!;
    };
    const css = expectAsset("/slow/blocking.css", "/slow/blocking.css", "css");
    const blocking = expectAsset("/slow/blocking.js", `${t.api}/slow/blocking.js`, "script");
    const widget = expectAsset("/slow/widget.js", `${t.api}/slow/widget.js`, "script");
    const hero = expectAsset("/slow/hero.png", "/slow/hero.png", "img");
    expect(css.d).toBeGreaterThanOrEqual(120);
    expect(blocking.d).toBeGreaterThanOrEqual(150);
    expect(widget.d).toBeGreaterThanOrEqual(300);
    expect(hero.d).toBeGreaterThanOrEqual(200);
    if (b.caps.renderBlocking) {
      expect([css.rb, blocking.rb, widget.rb]).toEqual([1, 1, undefined]);
    }
    // Requests are spans, the collector is the SDK's own, and nothing keeps its query.
    for (const a of assets) {
      expect(a.n).not.toContain("/api/");
      expect(a.n).not.toContain(t.collector.url);
    }
    const app = assets.find((a) => a.n === scriptOf("plain"));
    if (app) expect(app.d >= 50 || app.rb === 1).toBe(true);

    // Attribution, where the browser reports it.
    const va = view.va || {};
    if (b.caps.lcp) {
      expect(va.lcp).toMatchObject({ el: "img#hero", u: "/slow/hero.png" });
      expect(va.lcp!.rlt).toBeGreaterThanOrEqual(150);
    } else expect(va).not.toHaveProperty("lcp");
    if (b.caps.inp) {
      expect(va.inp).toMatchObject({ el: "button#slow.btn.primary", it: "pointer" });
      expect(va.inp!.pd).toBeGreaterThanOrEqual(140);
      if (b.caps.loaf) {
        expect(va.inp!.sc, "the longest script, from Long Animation Frames").toBeDefined();
        expect(va.inp!.sc!.d).toBeGreaterThanOrEqual(100);
        expect(va.inp!.sc!.u).toBe(scriptOf("plain"));
      } else expect(va.inp).not.toHaveProperty("sc");
    } else expect(va).not.toHaveProperty("inp");
    if (b.caps.cls) expect(va.cls?.el).toMatch(/^[a-z]/);
    else expect(va).not.toHaveProperty("cls");

    expect(t.collector.errors()).toEqual([]);
  });
});
