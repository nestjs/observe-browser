/**
 * Runs `fn` outside Angular's zone when there is one (zone.js). A timer or a
 * listener registered inside it makes Angular run change detection each time
 * it fires, and an interval there keeps the application from ever being
 * stable (`ApplicationRef.isStable`). Nothing the SDK does on its own
 * changes what an application renders.
 */
export const outsideZone = <T>(fn: () => T): T => {
  const root = (globalThis as any).Zone?.root;

  return root && typeof root.run == "function" ? root.run(fn) : fn();
};
