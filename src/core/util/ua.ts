export interface UserAgent {
  /** Browser. */
  b: string;
  /** Its major version. */
  bv: string;
  os: string;
  /** Device class. */
  dc: "desktop" | "mobile" | "tablet";
}

/** Checked in order: Edge and Opera say "Chrome", Chrome says "Safari". */
const BROWSERS: [string, RegExp][] = [
  ["Edge", /Edg(?:e|A|iOS)?\/(\d+)/],
  ["Opera", /OPR\/(\d+)/],
  ["Samsung Internet", /SamsungBrowser\/(\d+)/],
  ["Firefox", /(?:Firefox|FxiOS)\/(\d+)/],
  ["Chrome", /(?:Chrome|CriOS)\/(\d+)/],
  ["Safari", /Version\/(\d+).*Safari\//],
];

/**
 * The browser, OS and device class, read once from the user agent. Only
 * these four values leave the page; the UA string itself is never sent.
 *
 * iPadOS asks for desktop sites and says "Macintosh"; a Mac with a touch
 * screen is an iPad.
 */
export function parseUserAgent(
  ua: string = navigator.userAgent,
  touchPoints: number = navigator.maxTouchPoints || 0,
): UserAgent {
  let b = "Other";
  let bv = "";

  for (const [name, pattern] of BROWSERS) {
    const match = pattern.exec(ua);

    if (match) {
      b = name;
      bv = match[1];

      break;
    }
  }

  const iPadAsMac = /Macintosh/.test(ua) && touchPoints > 1;

  const os =
    /iPhone|iPad|iPod/.test(ua) || iPadAsMac
      ? "iOS"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Mac OS X|Macintosh/.test(ua)
              ? "macOS"
              : /Linux/.test(ua)
                ? "Linux"
                : "Other";

  const dc =
    /iPad|Tablet/.test(ua) ||
    iPadAsMac ||
    (os === "Android" && !/Mobile/.test(ua))
      ? "tablet"
      : /Mobi|iPhone|iPod|Android/.test(ua)
        ? "mobile"
        : "desktop";

  return { b, bv, os, dc };
}
