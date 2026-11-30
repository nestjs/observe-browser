/**
 * Which browsers run, and what each one can report.
 *
 * `E2E_BROWSERS=chrome,firefox,webkit` picks them; unset, every installed one
 * runs. Chrome is the installed Google Chrome (`channel: "chrome"`); Firefox
 * and WebKit are Playwright's builds, from `~/Library/Caches/ms-playwright`
 * (or wherever PLAYWRIGHT_BROWSERS_PATH points). Nothing is ever installed
 * from here: a browser named but missing fails the run.
 */
import { existsSync } from "node:fs";
import { chromium, firefox, webkit, type BrowserType, type LaunchOptions } from "playwright-core";

export type BrowserName = "chrome" | "firefox" | "webkit";
export const ALL: BrowserName[] = ["chrome", "firefox", "webkit"];
export const TYPES: Record<BrowserName, BrowserType> = { chrome: chromium, firefox, webkit };
export const LAUNCH: Record<BrowserName, LaunchOptions> = {
  chrome: { channel: "chrome" },
  firefox: {},
  webkit: {},
};

const CHROME: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: ["/opt/google/chrome/chrome"],
  win32: [
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
  ],
};

export function installed(name: BrowserName): boolean {
  if (name === "chrome") return (CHROME[process.platform] || []).some(existsSync);
  try {
    return existsSync(TYPES[name].executablePath());
  } catch {
    return false;
  }
}

export function selectBrowsers(): BrowserName[] {
  const asked = (process.env.E2E_BROWSERS || "").split(",").map((b) => b.trim().toLowerCase()).filter(Boolean);
  if (asked.length) {
    const unknown = asked.filter((b) => !ALL.includes(b as BrowserName));
    if (unknown.length) throw new Error(`E2E_BROWSERS: unknown ${unknown.join(", ")} (known: ${ALL.join(", ")})`);
    const missing = asked.filter((b) => !installed(b as BrowserName));
    if (missing.length) throw new Error(`E2E_BROWSERS names ${missing.join(", ")}, not installed here`);
    return [...new Set(asked)] as BrowserName[];
  }
  const found = ALL.filter(installed);
  if (!found.length) throw new Error("no browser installed: Google Chrome, or Playwright's Firefox or WebKit");
  return found;
}

/**
 * What each engine exposes, pinned: the tests assert a vital, an
 * attribution or `rb` where the engine has the API behind it, and its
 * absence where it has not. Each run probes the page and fails on drift, so
 * a browser update that adds an API shows up here first.
 */
export interface Caps {
  /** `largest-contentful-paint`: LCP and its attribution. */
  lcp: boolean;
  /** Event Timing with `interactionId`: web-vitals' INP. */
  inp: boolean;
  /** `layout-shift`: CLS. */
  cls: boolean;
  /** Long Animation Frames: INP's longest script (`va.inp.sc`). */
  loaf: boolean;
  /** `PerformanceResourceTiming.renderBlockingStatus`: assets' `rb`. */
  renderBlocking: boolean;
  /** `soft-navigation` entries: SPA views get their own paints. */
  softNavigation: boolean;
}

export const CAPS: Record<BrowserName, Caps> = {
  chrome: { lcp: true, inp: true, cls: true, loaf: true, renderBlocking: true, softNavigation: true },
  firefox: { lcp: true, inp: false, cls: false, loaf: false, renderBlocking: false, softNavigation: false },
  webkit: { lcp: false, inp: false, cls: false, loaf: false, renderBlocking: false, softNavigation: false },
};

/** Evaluated in the page: the same questions, answered by the engine. */
export const PROBE = `(() => {
  const t = (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes) || [];
  return {
    lcp: t.includes("largest-contentful-paint"),
    inp: typeof PerformanceEventTiming != "undefined" && "interactionId" in PerformanceEventTiming.prototype,
    cls: t.includes("layout-shift"),
    loaf: t.includes("long-animation-frame"),
    renderBlocking: typeof PerformanceResourceTiming != "undefined" && "renderBlockingStatus" in PerformanceResourceTiming.prototype,
    softNavigation: t.includes("soft-navigation"),
  };
})()`;
