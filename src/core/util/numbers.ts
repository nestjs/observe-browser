export const round = Math.round;

/** A share from 0 to 1; the default, 1, for anything that is not a number. */
export const clampRate = (value: number | undefined): number => {
  const n = +value!;

  return value == null || n !== n ? 1 : Math.min(1, Math.max(0, n));
};

/** `n` from 0 up to `max`; `max` for anything else. */
export const atMost = (n: number | undefined, max: number): number =>
  n! >= 0 ? Math.min(n!, max) : max;
