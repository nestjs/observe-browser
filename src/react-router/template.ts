type Params = Record<string, string | undefined>;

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

/**
 * The route template of a data router's `useMatches()`, rebuilt from the
 * deepest match's path and its params (every match carries the merged
 * params of the whole branch): `/orders/8812` with `{ id: "8812" }` is
 * `/orders/:id`, and a splat's run of segments is `:splat*`. The last param
 * is placed first, from the end, so `/new/users/new` with `{ id: "new" }` is
 * `/new/users/:id`. Undefined when the matches stop short of `pathname`: no
 * route matched it, and the core's folded path stays.
 */
export function matchesTemplate(
  matches: readonly { pathname: string; params: Params }[],
  pathname: string,
): string | undefined {
  const deepest = matches[matches.length - 1];

  if (!deepest || !samePath(deepest.pathname, pathname)) return;

  const { params } = deepest;
  const segments = segmentsOf(deepest.pathname);
  const shown = segments.map(decode);

  if (params["*"] != null) {
    // A splat ends its route, however many segments it ran to (none, too).
    const run = segmentsOf(params["*"]).length;

    segments.splice(segments.length - run, run, ":splat*");
    shown.splice(shown.length - run, run, "");
  }

  for (const name of Object.keys(params).reverse()) {
    const value = params[name];

    if (name === "*" || !value) continue;

    for (let i = segments.length - 1; i >= 0; i--) {
      if (shown[i] === value) {
        segments[i] = `:${name}`;
        shown[i] = "";

        break;
      }
    }
  }

  return "/" + segments.join("/");
}

/**
 * The template of matched route objects (declarative `<Routes>`), from
 * their own paths: each one joined under its parent's, so `orders` →
 * `:orderId` is `/orders/:orderId`. A splat (`*`) is `:splat*`, as
 * `matchesTemplate` names it; optional segments stay as written.
 */
export function pathTemplate(
  matches: readonly { route: { path?: string } }[],
): string {
  let template = "";

  for (const { route } of matches) {
    const path = route.path;

    if (!path) continue;

    template = path.startsWith("/")
      ? path
      : `${template.replace(/\/$/, "")}/${path}`;
  }

  return (
    template
      .replace(/\/{2,}/g, "/")
      .replace(/(^|\/)\*$/, "/:splat*")
      .replace(/(.)\/$/, "$1") || "/"
  );
}

/** A descendant `<Routes>`' template under its parent's splat route: `/settings/:splat*` + `/:tab`. */
export const nestedTemplate = (parent: string, own: string): string =>
  parent.replace(/\/?:splat\*$/, "") + (own === "/" ? "" : own) || "/";
