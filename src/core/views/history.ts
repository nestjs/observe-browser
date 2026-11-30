import { on, patch } from "../undo";
import { handleNavigation, restoredFromCache } from "./views";

/** Route changes: `pushState`, `replaceState`, back and forward, and a return from the back/forward cache. */
export function instrumentHistory(): void {
  for (const [method, nav] of [
    ["pushState", "push"],
    ["replaceState", "replace"],
  ] as const) {
    patch(
      history,
      method,
      (original) =>
        function (this: History) {
          const result = (original as any).apply(this, arguments);

          try {
            handleNavigation(nav);
          } catch {
            // Never the reason a navigation fails.
          }

          return result;
        },
    );
  }

  on(window, "popstate", () => handleNavigation("back"));

  on(window, "pageshow", (event: PageTransitionEvent) => {
    if (event.persisted) restoredFromCache(event.timeStamp);
  });
}
