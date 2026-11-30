import { maskUrls } from "../util/mask";
import { parseStack, type StackFrame } from "./stack";

/** Script URL (masked) → debug id, from `__observeDebugIds`; rebuilt when it gains keys. */
let debugIds: Record<string, string> = {};
let registeredCount = 0;

/**
 * Gives each frame its script's debug id (`observe-browser sourcemaps
 * inject`). An injected bundle registers one key, a stack taken as it runs:
 * its first frame names the bundle's URL, masked here as frames are.
 */
export function addDebugIds(frames: StackFrame[]): void {
  try {
    const registered = (globalThis as any).__observeDebugIds || {};
    const keys = Object.keys(registered);

    if (keys.length != registeredCount) {
      registeredCount = keys.length;
      debugIds = {};

      for (const key of keys) {
        const url = parseStack(maskUrls(key))[0]?.u;

        if (url) debugIds[url] = registered[key];
      }
    }

    for (const frame of frames)
      if (debugIds[frame.u]) frame.di = debugIds[frame.u];
  } catch {}
}

export function resetDebugIds(): void {
  debugIds = {};
  registeredCount = 0;
}
