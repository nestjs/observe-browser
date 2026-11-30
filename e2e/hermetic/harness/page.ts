/**
 * What the browser itself says, read in the page: the oracle the SDK's
 * beacons are checked against. Entries are taken from a buffered observer's
 * `takeRecords()`, synchronously, so nothing here waits on a timer.
 */
import type { Page } from "playwright-core";

export interface Facts {
  timeOrigin: number;
  nav: { type: string; responseStart: number; loadEventEnd: number; activationStart: number };
  fcp?: number;
  lcp: { startTime: number; id?: string; url?: string }[];
  shifts: { value: number; hadRecentInput: boolean }[];
  events: { name: string; duration: number; interactionId: number; startTime: number }[];
  resources: {
    name: string;
    initiatorType: string;
    startTime: number;
    responseEnd: number;
    transferSize: number;
    renderBlockingStatus?: string;
  }[];
}

const TAKE = `const take = (type) => {
  try {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) return [];
    const po = new PerformanceObserver(() => {});
    po.observe(type == "event" ? { type, buffered: true, durationThreshold: 16 } : { type, buffered: true });
    const list = po.takeRecords();
    po.disconnect();
    return list;
  } catch (e) {
    return [];
  }
};`;

export const facts = (page: Page): Promise<Facts> =>
  page.evaluate(`(() => {
  ${TAKE}
  const nav = performance.getEntriesByType("navigation")[0];
  const fcp = performance.getEntriesByName("first-contentful-paint")[0];
  return {
    timeOrigin: performance.timeOrigin,
    nav: { type: nav.type, responseStart: nav.responseStart, loadEventEnd: nav.loadEventEnd, activationStart: nav.activationStart || 0 },
    fcp: fcp && fcp.startTime,
    lcp: take("largest-contentful-paint").map((e) => ({ startTime: e.startTime, id: e.element && e.element.id, url: e.url })),
    shifts: take("layout-shift").map((e) => ({ value: e.value, hadRecentInput: e.hadRecentInput })),
    events: take("event").filter((e) => e.interactionId).map((e) => ({ name: e.name, duration: e.duration, interactionId: e.interactionId, startTime: e.startTime })),
    resources: performance.getEntriesByType("resource").map((e) => ({
      name: e.name,
      initiatorType: e.initiatorType,
      startTime: e.startTime,
      responseEnd: e.responseEnd,
      transferSize: e.transferSize,
      renderBlockingStatus: e.renderBlockingStatus,
    })),
  };
})()`);

/** Until the browser has an entry of `type` matching `test` (a JS expression over `e`). */
export const entry = (page: Page, type: string, test: string) =>
  page.waitForFunction(`(() => { ${TAKE} return take(${JSON.stringify(type)}).some((e) => ${test}); })()`, undefined, { timeout: 15_000 });

/**
 * Two idle periods in the page (a task each where there is no
 * requestIdleCallback): web-vitals hands the entries it observed to its
 * reports in an idle callback - one it caps at a second, as these are - so
 * after them it has reported what it saw.
 */
export const idle = (page: Page) =>
  page.evaluate(`(async () => {
  const next = () =>
    new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 1000 }) : setTimeout(r)));
  await next();
  await next();
})()`);
