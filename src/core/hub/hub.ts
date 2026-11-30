import { config } from "../context";
import { queueError } from "../errors/capture";
import { isRecording } from "../session/session";
import type { ObserveHub, WireSpan } from "../types";
import { matches } from "../util/fold";
import { spanId } from "../util/ids";
import { round } from "../util/numbers";
import { viewAt, type View } from "../views/views";
import { addListener } from "./events";

/** What `@nestjs/observe-browser/addons` hook into (types/hub.ts, ObserveHub). */
const hub: ObserveHub = {
  on: addListener,
  span(at, name, duration, kind, max) {
    const view = viewAt(at);

    name = name.slice(0, 200);

    if (
      view &&
      !view.done &&
      !matches(config.ignoreSpans, name) &&
      view.t.filter((existing) => existing.k == kind).length < max
    ) {
      const span: WireSpan = {
        n: name,
        s: spanId(),
        so: round(at - view.start),
        d: round(duration),
        k: kind,
        p: 0,
      };

      view.t.push(span);

      return span;
    }
  },
  error(cls, msg, tags, view) {
    if (isRecording())
      queueError(
        cls,
        msg,
        undefined,
        [],
        true,
        tags,
        undefined,
        view as View | undefined,
      );
  },
};

/** Hands the hub to each add-on `init` was given. */
export function installIntegrations(): void {
  // One of each name: the same add-on listed twice would record everything twice.
  const names: string[] = [];

  for (const x of config.integrations || []) {
    try {
      if (names.includes(x.name)) continue;
      names.push(x.name);
      x.setup(hub);
    } catch {
      // Without it, then.
    }
  }
}
