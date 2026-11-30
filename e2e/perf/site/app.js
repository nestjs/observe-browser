// The perf harness's page script - the app, not the SDK: a single-page app
// whose views come and go, doing the work a real one does. Plain JS in its
// own file, so a CPU profile tells its time from the SDK's (/sdk.js).
//
// window.__PERF__ (an init script) holds the SDK's options and the stubs;
// window.observe is the SDK when /sdk.js is on the page, absent on the
// control page, which does the same work without it.
(() => {
  const P = window.__PERF__ || {};
  const app = document.getElementById("app");
  const ROWS = P.rows ?? 120;
  let seq = 0;
  let pending = [];
  let restored = 0;

  addEventListener("pageshow", (event) => {
    if (event.persisted) restored++;
  });

  /**
   * A view: a heading, the two buttons a run clicks, and rows. It carries an
   * 8 KB payload only its DOM holds: a view kept alive after it was left
   * shows in the heap as well as in the node count.
   */
  function render(i) {
    const root = document.createElement("section");
    root.className = "view";
    root.innerHTML = `<h1>View ${i}</h1><p class="bar"><button id="next" class="btn nav">Next</button><button id="act" class="btn act" data-test="act">Act</button></p>`;
    const ul = document.createElement("ul");
    for (let r = 0; r < ROWS; r++) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="k">row ${r}</span> <b>${i}</b> <i class="leaf">${r * 7}</i>`;
      ul.append(li);
    }
    root.append(ul);
    root.__payload = new Array(1024).fill(i);
    app.replaceChildren(root);
    return root;
  }

  /** A route change as a router makes one, and what the new view loads. */
  function navigate() {
    const i = ++seq;
    history.pushState({ i }, "", `/v/${i}`);
    const root = render(i);
    const jobs = [];
    for (let k = 0; k < 3; k++) {
      jobs.push(fetch(`/api/items/${i}/parts/${k}?page=${i}`).then((r) => r.text(), () => {}));
    }
    jobs.push(
      new Promise((resolve) => {
        const x = new XMLHttpRequest();
        x.open("GET", `/api/xhr/${i}`);
        x.onloadend = resolve;
        x.send();
      }),
    );
    console.warn("rendered view", { i });
    // Every one unique: the SDK's per-page cap (100) is reached early, and
    // what it does past the cap is part of the soak.
    if (i % 4 === 0) {
      setTimeout(() => {
        throw new Error(`soak failure ${i}`);
      });
    }
    if (i % 7 === 0) void Promise.reject(new TypeError(`soak rejection ${i}`));
    if (i % 5 === 0) {
      const img = new Image(40, 40);
      jobs.push(new Promise((resolve) => (img.onload = img.onerror = resolve)));
      img.src = `/img/${i}.png?ms=60`;
      root.append(img);
    }
    pending = jobs;
  }

  /** A click handler with a little work in it: an interaction to time. */
  function act(button) {
    button.classList.toggle("on");
    let sum = 0;
    for (let k = 0; k < 20000; k++) sum += k;
    button.dataset.sum = String(sum);
  }

  document.addEventListener("click", (event) => {
    const t = event.target;
    if (t.id === "next") navigate();
    else if (t.id === "act") act(t);
  });

  /** Once the current view's requests and images have ended, and timers queued with them. */
  async function settled() {
    await Promise.all(pending);
    await new Promise((r) => setTimeout(r, 0));
    return seq;
  }

  const centre = (id) => {
    const r = document.getElementById(id).getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  };

  // --- per-operation benchmarks: the same calls with and without the SDK ----

  const view = (tag, i) => history.pushState({}, "", `/${tag}/${i}`);
  /** An error thrown `depth` frames down, as an app's would be. */
  function thrower(depth, i) {
    if (depth > 0) return thrower(depth - 1, i);
    throw new Error(`bench failure ${i}`);
  }
  function errorAt(depth, i) {
    try {
      thrower(depth, i);
    } catch (e) {
      return e;
    }
  }
  const time = (fn) => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  };

  const bench = {
    /** n fetches, 25 per view so each is a span (50 a view at most): only the calls and their settling are timed. */
    async fetch(n) {
      let ms = 0;
      for (let k = 0; k < n; k += 25) {
        view("bf", k);
        const t0 = performance.now();
        const batch = [];
        for (let j = 0; j < 25; j++) batch.push(fetch(`/api/bench/${k + j}/item?q=${j}`));
        await Promise.all(batch);
        ms += performance.now() - t0;
      }
      return ms;
    },
    /** n XHRs opened, sent and aborted at once: the wrapper's work, start to end, with no network wait. */
    xhr(n) {
      let ms = 0;
      for (let k = 0; k < n; k += 25) {
        view("bx", k);
        ms += time(() => {
          for (let j = 0; j < 25; j++) {
            const x = new XMLHttpRequest();
            x.open("GET", `/api/bench/${k + j}/xhr`);
            x.send();
            x.abort();
          }
        });
      }
      return ms;
    },
    /** console.warn with an object and an array (the console itself stubbed: only the wrapper is timed). */
    console: (n) =>
      time(() => {
        for (let i = 0; i < n; i++) console.warn("bench line", { i }, [i]);
      }),
    /** pushState route changes. */
    nav: (n) =>
      time(() => {
        for (let i = 0; i < n; i++) history.pushState({}, "", `/n/${i}`);
      }),
    /** Clicks on an element six levels down (the click breadcrumb's capture listener). */
    click: (n) => {
      const el = document.querySelector("li:nth-child(7) i.leaf");
      return time(() => {
        for (let i = 0; i < n; i++) el.click();
      });
    },
    /** captureError of errors thrown 10 frames down, each its own message; the errors are made either way. */
    capture: (n, from = 0) =>
      time(() => {
        for (let i = from; i < from + n; i++) {
          const e = errorAt(10, i);
          window.observe?.captureError(e);
        }
      }),

    /**
     * The most a page can hold for the hide-time flush: 99 closed views of
     * 50 spans each, the open one, 30 breadcrumbs, 100 errors with
     * 150-frame stacks and their trails. Then a second, so that closed
     * views are ready to go.
     */
    async worstCase() {
      Error.stackTraceLimit = 200;
      for (let v = 0; v < 99; v++) {
        view("w", v);
        const batch = [];
        for (let k = 0; k < 50; k++) batch.push(fetch(`/api/w/${v}/item/${k}?q=${k}`));
        await Promise.all(batch);
      }
      for (let k = 0; k < 30; k++) console.warn("worst case breadcrumb", k, { k });
      for (let e = 0; e < 100; e++) window.observe.captureError(errorAt(150, e));
      await new Promise((r) => setTimeout(r, 1100));
    },
    /** observe.flush(): the part before its first await (packing, serialising), then all of it. */
    async flush() {
      const t0 = performance.now();
      const p = window.observe.flush();
      const sync = performance.now() - t0;
      await p;
      return { sync, total: performance.now() - t0 };
    },
    /** The pagehide listener: everything packed and handed to sendBeacon, synchronously. */
    hide: () => time(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }))),

    /**
     * n fetches on the current view, one after another with a gap between
     * (a view that polls): each its own busy period. The cost per call of the
     * first and the last tenth, in µs.
     */
    async poll(n) {
      const tenth = Math.max(1, Math.round(n / 10));
      let first = 0;
      let last = 0;
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        await fetch(`/api/poll/${i}`);
        const ms = performance.now() - t0;
        if (i < tenth) first += ms;
        if (i >= n - tenth) last += ms;
        const until = performance.now() + 0.3;
        while (performance.now() < until);
      }
      return { firstUs: (first / tenth) * 1000, lastUs: (last / tenth) * 1000 };
    },
    /** n fetches on the current view, 100 at a time. */
    async fetchOneView(n) {
      const t0 = performance.now();
      for (let k = 0; k < n; k += 100) {
        const batch = [];
        for (let j = 0; j < 100; j++) batch.push(fetch(`/api/storm/${k + j}?q=${j}`));
        await Promise.all(batch);
      }
      return performance.now() - t0;
    },
  };

  window.perf = { navigate, settled, centre, bench, restored: () => restored, views: () => seq };
  render(0);
})();
