import type { WireAsset } from "../types";

const KINDS = ["script", "css", "font", "img", "media"] as const;

/** One group per kind, in KINDS order. */
const EXTENSION =
  /\.(?:(m?js|cjs)|(css)|(woff2?|ttf|otf|eot)|(png|jpe?g|gif|webp|avif|svg|ico|bmp)|(mp[34]|webm|og[gv]|wav|m4a|mov|m3u8))$/i;

const BY_INITIATOR: Record<string, WireAsset["k"]> = {
  script: "script",
  img: "img",
  image: "img",
  video: "media",
  audio: "media",
  track: "media",
};

/**
 * What a resource is, from its path's extension first and its
 * `initiatorType` after: a file a stylesheet loads has the initiator `css`
 * whether it is a font or an image, and a `<link>` loads stylesheets,
 * preloads and icons alike - one with no known extension that blocks
 * rendering is a stylesheet (`fonts.googleapis.com/css2`).
 */
export function assetKind(
  path: string,
  initiator: string,
  blocking: boolean,
): WireAsset["k"] {
  const m = EXTENSION.exec(path);

  return m
    ? KINDS[m.findIndex((group, i) => i && group) - 1]
    : BY_INITIATOR[initiator] ||
        (initiator == "link" && blocking ? "css" : "other");
}

/**
 * The assets a view sends: every render-blocking one, then the slowest of
 * the rest, `max` in all (the slowest blocking ones when they alone are
 * more). Sorts `list` in place.
 */
export const pickAssets = (list: WireAsset[], max: number): WireAsset[] =>
  list.sort((a, b) => (b.rb || 0) - (a.rb || 0) || b.d - a.d).slice(0, max);
