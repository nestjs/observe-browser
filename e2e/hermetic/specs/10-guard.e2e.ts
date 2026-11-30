/**
 * 10. The harness itself: nothing a page does may leave this machine. The
 * SDK's default endpoint is the hosted production API, so the page's guard
 * refuses sendBeacon, fetch and XHR to any other host before they are sent,
 * and the fixture fails a test on any request seen leaving it anyway.
 */
import { expect, it } from "vitest";
import { forEachBrowser, onThisMachine, start } from "../harness/fixture";

/** A reserved name (RFC 2606): it resolves nowhere, even past a broken guard. */
const AWAY = "https://e2e-guard.invalid/browser/v1/pk_away";

forEachBrowser("harness guard", (b) => {
  it("refuses a sendBeacon, fetch or XHR to another machine before it is sent", async () => {
    const t = await start(b);
    await t.open("/");
    const outcome = await t.eval<{ beacon: boolean; fetch: string; xhr: string }>(`(async () => {
      const away = ${JSON.stringify(AWAY)};
      const beacon = navigator.sendBeacon(away, "{}");
      const fetched = await fetch(away, { method: "POST", body: "{}" }).then(() => "sent", (e) => String(e));
      let xhr = "sent";
      try {
        const x = new XMLHttpRequest();
        x.open("POST", away);
        x.send("{}");
      } catch (e) {
        xhr = String(e);
      }
      return { beacon, fetch: fetched, xhr };
    })()`);
    expect(outcome.beacon).toBe(false);
    expect(outcome.fetch).toMatch(/refused a request leaving this machine/);
    expect(outcome.xhr).toMatch(/refused a request leaving this machine/);
    expect(await t.takeRefused()).toEqual([`beacon ${AWAY}`, `fetch ${AWAY}`, `xhr ${AWAY}`]);
    // The network watch saw the page's own requests (its document, bundle
    // and stylesheet), and none to another machine.
    expect(t.seen).toBeGreaterThanOrEqual(3);
    expect(t.leaks).toEqual([]);
  });

  it("tells this machine's URLs from any other's", () => {
    for (const url of ["http://127.0.0.1:5190/", "http://localhost:3000/x", "http://[::1]:80/", "data:text/plain,x", "about:blank"]) {
      expect(onThisMachine(url), url).toBe(true);
    }
    for (const url of [AWAY, "https://api.observe.nestjs.com/browser/v1/pk_x", "http://127.0.0.1.nip.io/", "http://localhost.example.com/", "ftp://127.0.0.1/"]) {
      expect(onThisMachine(url), url).toBe(false);
    }
  });
});
