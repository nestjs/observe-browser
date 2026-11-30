const decode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

/** Two paths are one if their decoded segments are, trailing slash or not. */
export const samePath = (a: string, b: string): boolean =>
  segmentsOf(a).map(decode).join("/") === segmentsOf(b).map(decode).join("/");

/** `$id` → `:id`, `{$id}.pdf` → `:id.pdf`, `{-$lang}` → `:lang?`, a splat (`$`, `{$}`) → `:_splat*`. */
const segmentOf = (segment: string): string =>
  segment === "$" || segment === "{$}"
    ? ":_splat*"
    : segment
        .replace(/\{-\$(\w+)\}/g, ":$1?")
        .replace(/\{\$(\w+)\}/g, ":$1")
        .replace(/^\$(\w+)$/, ":$1");

/**
 * A TanStack Router path (a route's `fullPath`) as a route template:
 * `/orders/$orderId` is `/orders/:orderId`, a splat `/files/$` is
 * `/files/:_splat*` (its param is `_splat`), and an index route's
 * `/orders/` is `/orders`.
 */
export const pathTemplate = (path: string): string =>
  "/" + segmentsOf(path).map(segmentOf).join("/");

/**
 * The same from a route id, for routers whose matches carry no `fullPath`:
 * a pathless layout (`_auth`), a group (`(admin)`) and an un-nesting `_`
 * (`posts_`) are no part of the path, and the root is `__root__`.
 */
export const routeIdTemplate = (routeId: string): string =>
  pathTemplate(
    segmentsOf(routeId)
      .filter((segment) => !/^_|^\(.*\)$/.test(segment))
      .map((segment) => segment.replace(/_$/, ""))
      .join("/"),
  );
