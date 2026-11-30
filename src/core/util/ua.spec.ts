import { parseUserAgent } from "./ua";

it.each([
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    0,
    { b: "Chrome", bv: "131", os: "macOS", dc: "desktop" },
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70",
    0,
    { b: "Edge", bv: "131", os: "Windows", dc: "desktop" },
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    0,
    { b: "Firefox", bv: "133", os: "Windows", dc: "desktop" },
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    5,
    { b: "Safari", bv: "18", os: "iOS", dc: "mobile" },
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
    5,
    { b: "Chrome", bv: "131", os: "iOS", dc: "mobile" },
  ],
  // iPadOS asks for the desktop site.
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    5,
    { b: "Safari", bv: "18", os: "iOS", dc: "tablet" },
  ],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    0,
    { b: "Safari", bv: "18", os: "macOS", dc: "desktop" },
  ],
  [
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
    5,
    { b: "Samsung Internet", bv: "26", os: "Android", dc: "mobile" },
  ],
  [
    "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    5,
    { b: "Chrome", bv: "131", os: "Android", dc: "tablet" },
  ],
  [
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    0,
    { b: "Chrome", bv: "131", os: "ChromeOS", dc: "desktop" },
  ],
  [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
    0,
    { b: "Opera", bv: "115", os: "Linux", dc: "desktop" },
  ],
  ["curl/8.4.0", 0, { b: "Other", bv: "", os: "Other", dc: "desktop" }],
] as const)("%s", (ua, touch, expected) =>
  expect(parseUserAgent(ua, touch)).toEqual(expected),
);
