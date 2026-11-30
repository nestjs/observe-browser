/**
 * Query-string masking, with the Nest agent's definition of "this key names
 * a credential" (the one `@nestjs/observe` redacts by) plus the keys
 * only a URL makes sensitive (`code`, `state`, `sig`,
 * `key`). Keys are kept and values replaced, as the agent does: knowing a
 * page carried a `token` helps; knowing which token does not.
 *
 * Smaller than the agent's: values that are JSON are not parsed, and a value
 * that is itself a URL is read at most three levels deep.
 */

/** What a credential's name ends in: `resetToken`, `client_secret`. */
const SUFFIXES =
  "password passwd secret token credential credentials signature jwt cookie apikey privatekey accesskey secretkey sessionid authorization".split(
    " ",
  );

/** Words that mark a key wherever they sit in it: `passwordConfirmation`. */
const WORDS = ["password", "passwd", "secret", "credential", "credentials"];

/** Nouns found even run together with other words: `PASSWORDHASH`. */
const STEMS = ["password", "passwd", "credential"];

/** A credential only as the whole key or its last word: `db_pwd`, `x-auth`. */
const SHORT = ["pwd", "auth"];

/** Sensitive in a URL, ordinary elsewhere: an OAuth code, an API key. */
const URL_ONLY = ["code", "state", "sig", "key"];

const stripDigits = (s: string): string => s.replace(/\d+$/, "");

export function isSensitiveKey(rawKey: string): boolean {
  // Bounded: a key is client data, and the patterns below are linear only
  // in the length of what they are given.
  const key = rawKey.slice(0, 128);
  const n = key.toLowerCase().replace(/[-_. [\]]/g, "");
  const stem = stripDigits(n);

  if (
    SHORT.includes(n) ||
    SHORT.includes(stem) ||
    URL_ONLY.includes(n) ||
    SUFFIXES.some((s) => stem.endsWith(s)) ||
    STEMS.some((s) => n.includes(s))
  ) {
    return true;
  }

  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  return (
    SHORT.includes(stripDigits(words[words.length - 1] || "")) ||
    words.some((w) => WORDS.includes(w))
  );
}

/** `[REDACTED]`, as a URL carries it. */
const MASKED = "%5BREDACTED%5D";

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};

/**
 * The URL with the values of sensitive parameters masked: in the query, in
 * the fragment (`#access_token=`) and behind a path's `;` (`;jsessionid=`).
 * A URL with nothing to mask comes back as the same string.
 */
export function maskUrl(url: string, depth = 0): string {
  const at = url.search(/[?#;]/);

  if (at < 0) return url;

  return (
    url.slice(0, at) +
    url
      .slice(at)
      .replace(/([?#&;])([^?#&;=]*)=([^?#&;]*)/g, (all, sep, key, value) => {
        if (isSensitiveKey(decode(key))) return `${sep}${key}=${MASKED}`;

        const inner = decode(value);

        if (depth < 3 && /[?#;]/.test(inner)) {
          const masked = maskUrl(inner, depth + 1);

          if (masked !== inner) {
            return `${sep}${key}=${encodeURIComponent(masked)}`;
          }
        }

        return all;
      })
  );
}

/**
 * Every URL in a stack or a message with its sensitive query values masked,
 * a frame's `:line:col` kept: `…/a.js?token=t:1:2` → `…/a.js?token=[REDACTED]:1:2`.
 */
export const maskUrls = (text: string): string =>
  text.replace(/\b[a-z][\w+.-]*:\/\/[^\s()]+/gi, (token) => {
    const [, url, position] = /^(.*?)((?::\d+){0,2})$/.exec(token)!;

    return maskUrl(url) + position;
  });

/**
 * A resource's URL as attribution and asset timing send it: the path alone
 * for this page's origin, origin + path for any other, with the query and
 * fragment left out and a path's `;` parameters masked. Nothing for an
 * empty or non-http(s) URL: a `data:` or `blob:` URL is the content itself.
 */
export function shortUrl(raw: string | undefined): string | undefined {
  try {
    const u = new URL(raw!, location.href);

    if (raw && /^https?:$/.test(u.protocol)) {
      return (
        (u.origin == location.origin ? "" : u.origin) + maskUrl(u.pathname)
      ).slice(0, 512);
    }
  } catch {
    // Not a URL: nothing to send.
  }
}
