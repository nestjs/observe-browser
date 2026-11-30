import { clearBreadcrumbs } from "./breadcrumbs/breadcrumbs";
import { forgetLoad } from "./errors/capture";
import { dropQueue } from "./transport/queue";
import { views } from "./views/views";

/** Nothing held is sent, and nothing more is added to the views held. */
export function dropAll(): void {
  dropQueue();
  clearBreadcrumbs();
  forgetLoad();
  for (const view of views) view.done = true;
}
