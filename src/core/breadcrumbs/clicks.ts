import { emit } from "../hub/events";
import { isRecording } from "../session/session";
import { on } from "../undo";
import { describeElement } from "../util/element";
import { perfNow } from "../util/time";
import { rememberInput } from "../views/input";
import { currentView, handleNavigation } from "../views/views";
import {
  maxBreadcrumbs,
  breadcrumbOptions,
  recordBreadcrumb,
} from "./breadcrumbs";

/**
 * Clicks, as breadcrumbs, and key presses beside them as the last thing the
 * user did: what a request that follows was started by.
 */
export function instrumentClicks(): void {
  if (maxBreadcrumbs && breadcrumbOptions.clicks !== false) {
    // Capture phase: recorded before the page's own handler runs, and so
    // before an error that handler throws.
    on(
      document,
      "click",
      (event: Event) => {
        // In the view of the URL as it is now: see `handleNavigation`.
        const target =
          isRecording() &&
          (handleNavigation("back", true),
          describeElement(event.target as Node));

        if (target) {
          recordBreadcrumb({ k: "click", m: target });

          emit(
            "input",
            rememberInput({ m: target, t: perfNow(), v: currentView }),
          );
        }
      },
      true,
    );

    // A key press starts requests too (a form sent with Enter, a search as
    // you type): remembered for them, without a breadcrumb of its own.
    on(
      document,
      "keydown",
      (event: Event) => {
        const target =
          isRecording() &&
          (handleNavigation("back", true),
          describeElement(event.target as Node));

        if (target)
          emit(
            "input",
            rememberInput({ m: target, t: perfNow(), v: currentView }),
          );
      },
      true,
    );
  }
}
