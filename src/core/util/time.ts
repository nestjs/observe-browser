/** Now on the performance timeline: milliseconds since the page's time origin. */
export const perfNow = (): number => performance.now();

/** A time in epoch milliseconds, as the wire carries one. */
export const toIso = (ms: number): string =>
  new Date(Math.round(ms)).toISOString();
