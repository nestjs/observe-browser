/**
 * What `init` attaches to the page - listeners, patched methods, timers,
 * observers - each with the way to take it off again, for `close()`.
 */
let undoers: (() => void)[] = [];

export function on(
  target: EventTarget,
  type: string,
  fn: (event: any) => void,
  capture?: boolean | AddEventListenerOptions,
): void {
  target.addEventListener(type, fn, capture);
  undoers.push(() => target.removeEventListener(type, fn, capture));
}

export function patch<T extends object, K extends keyof T>(
  target: T,
  key: K,
  wrap: (original: T[K]) => T[K],
): void {
  const original = target[key];

  target[key] = wrap(original);

  undoers.push(() => {
    target[key] = original;
  });
}

/** Something else to undo when the SDK is torn down. */
export function onTeardown(fn: () => void): void {
  undoers.push(fn);
}

/** Takes everything off again, last attached first. */
export function undoAll(): void {
  for (const fn of undoers.reverse()) fn();
  undoers = [];
}
