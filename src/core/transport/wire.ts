/** What a beacon says of the page, and a view as it travels. */
import { config, SDK_VERSION } from "../context";
import { applyBeforeSend } from "../hooks/hooks";
import { session, userAgent, userId } from "../session/session";
import type { WireView } from "../types";
import { clockOffset } from "../util/ids";
import { round } from "../util/numbers";
import { toIso, perfNow } from "../util/time";
import { pickAssets } from "../views/assets";
import { maxAssets } from "../views/resources";
import type { View } from "../views/views";

export const beaconHead = () => ({
  v: 1,
  sdk: SDK_VERSION,
  rel: config.release,
  env: config.environment,
  sid: session.id,
  uid: userId,
  sr: session.sr,
  ua: userAgent,
});

export function toWireView(view: View): WireView | undefined {
  const wire: WireView = {
    id: view.id,
    rt: view.rt,
    url: view.url,
    nav: view.nav,
    at: toIso(view.startedAt + clockOffset()),
  };

  if (Object.keys(view.vit).length) wire.vit = { ...view.vit };
  if (view.ld != null) wire.ld = view.ld;

  // A stretch still running counts up to now: that time was spent waiting.
  const busyTime =
    (view.fm || 0) +
    (view.inFlight
      ? Math.max(0, Math.min(perfNow(), view.end ?? Infinity) - view.busySince!)
      : 0);

  if (busyTime) wire.fm = round(busyTime);
  if (view.t.length) wire.t = view.t;
  if (view.ec) wire.ec = view.ec;
  if (view.va) wire.va = view.va;

  if (view.a.length)
    wire.a = pickAssets(view.a, maxAssets).sort((x, y) => x.so - y.so);

  return applyBeforeSend("view", wire);
}
