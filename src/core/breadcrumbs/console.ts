import { isRecording } from "../session/session";
import { patch } from "../undo";
import {
  maxBreadcrumbs,
  breadcrumbOptions,
  recordBreadcrumb,
  printable,
} from "./breadcrumbs";

/** Inside a console wrapper's own work, which logs nothing more. */
let insideWrapper = false;

/** Console lines of the levels asked for (`warn` and `error` unless told otherwise), as breadcrumbs. */
export function instrumentConsole(): void {
  try {
    for (const level of (maxBreadcrumbs &&
      breadcrumbOptions.console !== false &&
      (breadcrumbOptions.console || ["warn", "error"])) ||
      []) {
      if (typeof console[level] == "function") {
        patch(
          console,
          level,
          (original) =>
            function (this: unknown, ...args: unknown[]) {
              // Nothing logged while recording is recorded again, and the
              // SDK's own `[observe]` lines are not the page's.
              if (!insideWrapper && isRecording()) {
                insideWrapper = true;

                try {
                  const message = args.map(printable).join(" ");

                  if (!message.startsWith("[observe]")) {
                    recordBreadcrumb({
                      k: "console",
                      m: message.slice(0, 200),
                      lv: level,
                      x: args.find((argument) => argument instanceof Error),
                    });
                  }
                } catch {
                  // An argument with no string form: no breadcrumb.
                }

                insideWrapper = false;
              }

              return original.apply(this, args);
            },
        );
      }
    }
  } catch {
    // A console that cannot be wrapped keeps working as it was.
  }
}

export function resetConsole(): void {
  insideWrapper = false;
}
