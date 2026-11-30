/**
 * A path as a route template, for pages without an adapter and for the
 * fetch/XHR spans: every segment that looks like an id becomes `:id`, as the
 * API folds job names (`/orders/8812` → `/orders/:id`). Left in, every order
 * would be a route of its own, and an app keeps a limited number of routes.
 *
 * An id is a number, a UUID, a hex hash of 16+ digits (Mongo ids, content
 * hashes) or a 20+ character run of letters and digits that has both (ULIDs,
 * base62 keys). Slugs with dashes stay: `/blog/how-we-ship-2026` is a page.
 * A segment's `;` parameters are no part of a route, and can be a session
 * (`;jsessionid=`): they are left out.
 */
const ID =
  /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[a-f]*\d)[0-9a-f]{16,}|(?=[a-z]*\d)(?=\d*[a-z])[a-z0-9]{20,})$/i;

export const foldPath = (path: string): string =>
  path
    .split("/")
    .map(
      (segment) => (
        (segment = segment.replace(/;.*/, "")),
        ID.test(segment) ? ":id" : segment
      ),
    )
    .join("/");

/** Whether a URL matches any of `patterns`: a substring, or a RegExp. */
export function matches(
  patterns: (string | RegExp)[] | undefined,
  value: string,
): boolean {
  return !!patterns?.some((p) => {
    if (typeof p === "string") return value.includes(p);

    // A global or sticky pattern carries `lastIndex` from its last match.
    p.lastIndex = 0;

    return p.test(value);
  });
}
