<p align="center">
  <a href="https://observe.nestjs.com" target="_blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="NestJS Logo" /></a>
</p>

<p align="center">The browser SDK for <a href="https://observe.nestjs.com" target="_blank">NestJS Observe</a> — page views, Web Vitals, fetch/XHR spans and errors, joined to the traces your <a href="https://nestjs.com" target="_blank">NestJS</a> application records.</p>

<p align="center">
<a href="https://www.npmjs.com/package/@nestjs/observe-browser"><img src="https://img.shields.io/npm/v/@nestjs/observe-browser.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/package/@nestjs/observe-browser"><img src="https://img.shields.io/npm/dm/@nestjs/observe-browser.svg" alt="NPM Downloads" /></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://www.observe-demo.nestjs.com/dashboard"><b>Live demo</b></a> ·
  <a href="https://observe.nestjs.com"><b>Website</b></a> ·
  <a href="https://docs.nestjs.com">Documentation</a>
</p>

## What it is

`@nestjs/observe-browser` records what a page does in the browser and sends it to NestJS Observe, where it joins the traces your Nest application records with [`@nestjs/observe`](https://www.npmjs.com/package/@nestjs/observe): a slow page, the request behind it and the handler that served it are one trace.

Call `observe.init()` once, and the page starts reporting:

- **Views** — every page load and route change, named by its route template (`/orders/:id`).
- **Web Vitals** — LCP, INP, CLS, FCP and TTFB per view, with the element, script or resource behind each.
- **Requests** — a span per fetch and XHR, carrying `traceparent` to your own origin and the APIs you list, so the backend trace continues the page's.
- **Errors** — uncaught errors and rejections, and what you capture, with stack frames, the `cause` chain and the breadcrumbs that led up to them.
- **Custom spans** — time anything with `observe.span()`.

It adds about 18 KB minified and gzipped to a bundle, web-vitals included, and has adapters for [Angular, React, React Router, TanStack Router, Next.js and Vue](#frameworks).

## Installation

```bash
$ npm install @nestjs/observe-browser
```

## Quick start

```ts
import { observe } from "@nestjs/observe-browser";

observe.init({
  publicKey: "pk_…", // the browser app's public key; safe to ship
  release: "2f1c9e7", // the build, to match uploaded source maps
  environment: "production",
  // Your API's origin, when it isn't the page's own.
  tracePropagationTargets: ["https://api.example.com"],
});
```

Call it once, as early as the page allows. It is safe to import and call on a server, where it does nothing, and it never throws.

### API on another origin

The page's calls to your API carry `traceparent` and `tracestate`, and `@nestjs/observe` continues the page's trace from them: a page view and the API requests it made are one trace.

Calls to the page's own origin always carry them. An API on another origin — `app.example.com` calling `api.example.com`, or another port on `localhost` — gets them only when `tracePropagationTargets` lists it. The list adds to the page's own origin, so the API is all it needs. Leave the option out when the API is served from the page's origin.

Without it, the calls succeed but carry no trace headers, so the page and the API report two separate traces. This is easy to miss: behind a dev-server proxy the API is on the page's origin, so traces join locally and split in production.

If the API's CORS sets `allowedHeaders`, add both headers there first: a listed API whose CORS refuses them fails the browser's preflight, and the calls themselves break. Nest's `enableCors()` with no `allowedHeaders` accepts them already.

```ts
// main.ts of the Nest API — only if it sets allowedHeaders
app.enableCors({
  origin: ["https://app.example.com"],
  allowedHeaders: [
    // ...the headers you allow already
    "traceparent",
    "tracestate",
  ],
});
```

## Frameworks

Each adapter is its own entry point and imports only its own framework. Each takes the options `init()` takes, `tracePropagationTargets` among them; the examples below leave it out for brevity.

### Angular (19 and later)

```ts
import { provideObserve } from "@nestjs/observe-browser/angular";

bootstrapApplication(App, {
  providers: [provideRouter(routes), provideObserve({ publicKey: "pk_…" })],
});
```

It starts the SDK, names each view by its route template, and reports what reaches your `ErrorHandler`: your own handler keeps running, whichever order the providers are in. With zone.js the SDK works outside Angular's zone, so it triggers no change detection and the application becomes stable as usual.

To start the SDK yourself and take only the error handler, call `observe.init()` before bootstrapping and provide `ObserveErrorHandler`:

```ts
import { ObserveErrorHandler } from "@nestjs/observe-browser/angular";

providers: [{ provide: ErrorHandler, useClass: ObserveErrorHandler }]
```

### React

```tsx
import { observe } from "@nestjs/observe-browser";
import { ObserveErrorBoundary, observeRootErrorHandlers } from "@nestjs/observe-browser/react";

observe.init({ publicKey: "pk_…" });

// React 19: report what reaches the root.
createRoot(container, observeRootErrorHandlers()).render(
  <ObserveErrorBoundary fallback={<p>Something went wrong.</p>}>
    <App />
  </ObserveErrorBoundary>,
);
```

`ObserveErrorBoundary` is a plain class component, for React 18 and later; `observeRootErrorHandlers` needs React 19, which added the root's error options.

### React Router (6.4 and later)

Start the SDK with `observe.init()`, then name the views:

```tsx
// Framework mode, or any data router: once, ahead of the routes.
import { ObserveRoutes, useObserveRouteError } from "@nestjs/observe-browser/react-router";

export function Layout({ children }) {
  return <html><body><ObserveRoutes />{children}<Scripts /></body></html>;
}
export function ErrorBoundary() {
  useObserveRouteError(); // reports what the boundary shows, once
  …
}
```

```tsx
// Declarative routes: this entry's Routes in place of React Router's.
import { BrowserRouter, Route } from "react-router";
import { Routes } from "@nestjs/observe-browser/react-router";
```

If you build routes with the `useRoutes` hook, import it from this entry too: it is React Router's, naming the views.

For a data router you can instead wrap it, without rendering anything: `withObserveRouter(createBrowserRouter(routes))` from `@nestjs/observe-browser/react`. Both give a route the same name.

### TanStack Router

```ts
import { observeOnCatch, withObserveRouter } from "@nestjs/observe-browser/tanstack-router";

const router = withObserveRouter(
  createRouter({ routeTree, defaultOnCatch: observeOnCatch, defaultErrorComponent: ErrorPage }),
);
```

TanStack Router calls `onCatch` only for routes with an error component, so set `defaultErrorComponent`, or call `useObserveError(error)` in your own.

### Next.js (15.3 and later)

```ts
// instrumentation-client.ts
import { initObserve } from "@nestjs/observe-browser/next";
initObserve({ publicKey: process.env.NEXT_PUBLIC_OBSERVE_KEY! });
```

```tsx
// app/layout.tsx (or pages/_app.tsx)
import { ObserveRoutes } from "@nestjs/observe-browser/next";
<body><ObserveRoutes />{children}</body>
```

```tsx
// app/error.tsx
"use client";
import { useObserveError } from "@nestjs/observe-browser/next";
export default function ErrorPage({ error }) {
  useObserveError(error);
  …
}
```

### Vue 3 (3.3 and later)

```ts
import { observePlugin } from "@nestjs/observe-browser/vue";

const app = createApp(App);
app.use(router);
app.use(observePlugin, { publicKey: "pk_…" });
app.mount("#app");
```

It starts the SDK, names views by vue-router's route templates, and reports what reaches `app.config.errorHandler`, tagged with the component, then hands it to your own handler.

## Route names

A view's route is the template your router matched, written the same way whatever the framework:

| In the router | Sent as |
|---|---|
| A param: `:id`, `$id`, `[id]` | `/orders/:id` |
| An optional param | `/users/:id?`, with or without its value |
| A splat or catch-all | `/files/:splat*` (React Router, Angular's `**`), `/files/:_splat*` (TanStack), the param's own name in Vue and Next (`/:pathMatch*`, `/:slug*`) |

- **Add a catch-all route.** A URL no route matches keeps its path with ids folded (`/nope/:id`), so every shape of wrong URL becomes a route of its own. With a catch-all route they are all one.
- **Under a base path**, matched routes are named without it and unmatched URLs with it.
- **Without an adapter**, views are named by the URL's path with ids folded: numbers, UUIDs and long hashes become `:id`. Call `observe.setRoute("/orders/:id")` yourself to do better.
- **Naming views yourself** in a setup the adapters do not cover: each adapter exports the function it builds a template with. `routeTemplateOf` takes the router's state in `/angular` (a route snapshot), `/react` (a data router's matches) and `/vue` (a route location); `/next` has `appRouteTemplate(pathname, params)` and `pagesRouteTemplate(pathname)`. Pass the result to `observe.setRoute()`.

## What a view is

A view starts at a page load or a route change and is sent once: when it ends, or when the tab is hidden, whichever comes first.

If the user comes back to a tab whose view was already sent and the page does something (a request, a click, an error), a new view of the same route starts, with `navigation: "back"`. So a long stay on one route across several tab switches is several views.

- A return with nothing after it starts no view, and neither does what a page does while it is hidden (a poll, an analytics request).
- A page that refetches when its tab regains focus (TanStack Query and SWR do by default) starts a view on every return.
- `viewOnReturn: false` turns this off: after a tab is hidden, the view that was sent records nothing more until the next route change. Errors and custom spans still go.

## Options

| Option | Default | |
|---|---|---|
| `publicKey` | required | The browser app's key, `pk_…`. |
| `enabled` | `true` | `false`: `init()` does nothing. |
| `endpoint` | the hosted API | Point it at a first-party proxy to get past ad blockers. |
| `release` | none | The build, ≤ 64 characters; matches uploaded source maps. |
| `environment` | none | `production`, `staging`, …, ≤ 32 characters. |
| `sampleRate` | `1` | Share of sessions recorded. An unsampled session sends nothing. |
| `errorSampleRate` | `1` | Share of errors kept within a recorded session. |
| `viewSampleRate` | `1` | Share of views, or a function of `{ route, url, navigation }`. Its `route` is the folded URL path, not the adapter's template: the view has not been named yet. |
| `tracePropagationTargets` | - | Other origins whose requests get `traceparent` and `tracestate`, on top of the page's own, which always does: strings match as substrings of the URL, RegExps are tested. `[]` sends them nowhere. |
| `openTelemetry` | `"auto"` | A view started inside an active OpenTelemetry span takes its trace id. `"off"`: never. |
| `consent` | `"granted"` | `"pending"` holds everything until `observe.consent(true)`. |
| `viewOnReturn` | `true` | A new view when the user returns to a tab whose view was sent. See [What a view is](#what-a-view-is). |
| `beforeSend`, `beforeSendSpan`, `beforeBreadcrumb` | none | See [Hooks](#hooks). |
| `ignoreErrors`, `allowUrls`, `ignoreUrls`, `ignoreSpans` | none | Strings match as substrings, RegExps are tested. |
| `breadcrumbs` | on | `false`, or `{ console, clicks, navigation, fetch, max }`. |
| `attribution` | `true` | What made each Web Vital what it was. |
| `assets` | on | The view's slowest and render-blocking resources. `false`, or `{ max, minDurationMs }`. |
| `integrations` | none | [Add-ons](#add-ons). |
| `debug` | `false` | Log what is queued, sent, dropped and capped. |

A sample rate that is not a number counts as `1`, with a warning.

## API

```ts
observe.init(options);
observe.setUser({ id: "u_42" }); // null clears it
observe.captureError(error, { tags: { cart: "c1" }, handled: true });
observe.addBreadcrumb({ message: "opened the cart", level: "info" });

// Custom spans
await observe.span("checkout", async (span) => {
  span.setTag("items", 3);
  await pay();
});
const span = observe.startSpan("render", { op: "ui" });
span.end();

// Spans nest by naming their parent; fail() marks one failed.
const checkout = observe.startSpan("checkout");
const payment = observe.startSpan("pay", { parent: checkout });
payment.addTags({ method: "card", retry: false }).fail(new Error("declined")).end();
checkout.end();

observe.setRoute("/orders/:id"); // adapters do this for you
observe.currentTraceId(); // the current view's trace id
observe.consent(true);
await observe.flush(); // send what is ready now
observe.close(); // stop, and restore fetch, XHR, history and console
```

`currentTraceId()` returns the id as Observe shows it, a UUID. A request's `traceparent` header carries the same id as 32 hex digits, without the dashes.

## Hooks

The hooks are handed readable objects, and what they return is what is sent. Return `null` to drop.

```ts
observe.init({
  publicKey: "pk_…",
  beforeSend(event) {
    if (event.type === "error") {
      if (event.error.message.includes("ResizeObserver")) return null;
      event.error.tags = { ...event.error.tags, team: "checkout" };
    } else {
      event.view.url = event.view.url.replace(/\/invite\/[^/]+/, "/invite/…");
    }
    return event;
  },
  beforeSendSpan: (span) => (span.name.startsWith("debug.") ? null : span),
  beforeBreadcrumb: (crumb) => (crumb.type === "console" ? null : crumb),
});
```

The shapes are exported as types: `ObserveViewData` (`route`, `url`, `navigation`, `vitals`, `requests`, `assets`, …), `ObserveErrorData` (`name`, `message`, `stack`, `frames`, `handled`, `tags`, `breadcrumbs`, `causes`, …), `ObserveSpanData` and `ObserveBreadcrumbData`. A hook that throws drops the item: it may be the one keeping something private out.

## Privacy

- Elements are named by tag, id, classes and test attributes, never by their text or an input's value.
- URLs are sent as paths. The values of query parameters that look like credentials (`token`, `password`, `code`, …) are masked, in page URLs, stacks and messages.
- Console breadcrumbs keep strings and the names of errors; objects are sent as `{…}`.
- The user agent string is not sent, only browser, major version, OS and device class.

### Consent

```ts
observe.init({ publicKey: "pk_…", consent: "pending" });
// later
observe.consent(true); // or false
```

While pending, nothing leaves the page: no beacon, no session in `sessionStorage`, no trace header on a request. What happens meanwhile is held in memory, within the SDK's usual limits, and sent once consent is granted, or dropped once it is refused.

## Tracing across to your API

Same-origin requests get `traceparent` and `tracestate`, and `@nestjs/observe` continues the page's trace from them. An API on another origin goes in `tracePropagationTargets`, and its CORS has to let both headers through — see [API on another origin](#api-on-another-origin). A `traceparent` already on a request (from OpenTelemetry, say) is kept, never overwritten.

## Add-ons

Opt-in, outside the core's size:

```ts
import { clickSpans, errorData, failedRequests, longFrames } from "@nestjs/observe-browser/addons";

observe.init({
  publicKey: "pk_…",
  integrations: [failedRequests(), clickSpans(), longFrames(), errorData()],
});
```

| Add-on | |
|---|---|
| `failedRequests({ statuses, network, targets })` | A failed fetch or XHR becomes a handled error, `GET /api/orders/:id → 500`. Default: 5xx. |
| `clickSpans()` | A click or key press that started requests, or took 50 ms or more, becomes a span of its view. |
| `longFrames({ minDurationMs })` | A long animation frame becomes a span, named by its longest script (Chromium). |
| `errorData()` | Up to 10 of an error's own primitive fields (`code`, `status`) are sent with it. |

## Source maps

Give `init` a `release`, then upload the build's maps for it. The upload token (`ut_…`) is read from `OBSERVE_UPLOAD_TOKEN`.

### Vite

```ts
import { observeSourceMaps } from "@nestjs/observe-browser/vite";

export default defineConfig({
  build: { sourcemap: "hidden" },
  plugins: [observeSourceMaps({ release: process.env.RELEASE! })],
});
```

### webpack (and Next.js on webpack)

```js
const { observeSourceMaps } = require("@nestjs/observe-browser/webpack");

module.exports = {
  devtool: "hidden-source-map",
  plugins: [observeSourceMaps({ release: process.env.RELEASE })],
};
```

In Next.js, add it to the client build only:

```js
// next.config.js
module.exports = {
  productionBrowserSourceMaps: true,
  webpack(config, { isServer, dev }) {
    if (!isServer && !dev) config.plugins.push(observeSourceMaps({ release: process.env.RELEASE }));
    return config;
  },
};
```

From Next.js 16, `next build` uses Turbopack unless given `--webpack`, and Turbopack runs no webpack plugins: after a Turbopack build, use the CLI.

Both plugins give each script its debug id during the build, before anything is written, and change no file afterwards: what another plugin hashes once the scripts are final (an integrity attribute, a service worker's precache list) is the file that ships. On webpack 5 the id goes in right after the source maps are made, so a production build's `[contenthash]` counts it too. On webpack 4, which has no stage for that, the scripts are changed after they are emitted: there, pass `debugIds: false` if another plugin hashes them, or use the CLI before that step.

### CLI

```bash
$ npx @nestjs/observe-browser sourcemaps inject dist
$ npx @nestjs/observe-browser sourcemaps upload dist --release 2f1c9e7 --url-prefix ~/assets
```

`inject` writes a debug id into each script that has a map, and into the map; run it before anything hashes the scripts, and deploy the injected files.

### Plugin options

| Option | Default | |
|---|---|---|
| `release` | required | The same value the app passes to `observe.init`. |
| `uploadToken` | `OBSERVE_UPLOAD_TOKEN` | Without one, nothing is uploaded and the build goes on. |
| `endpoint` | `OBSERVE_ENDPOINT`, else the hosted API | |
| `urlPrefix` | the bundler's public path | Where the output directory is served from, `~/static`. |
| `deleteAfter` | `false` | Delete the `.map` files once uploaded, so a deploy does not publish them. |
| `debugIds` | `true` | Inject debug ids. |
| `failOnError` | `true` | `false`: a failed upload is logged and the build finishes. |

## Limits

The SDK bounds what it records, so a broken page cannot flood your project or its own memory.

| | Limit |
|---|---|
| Errors | 100 an hour per page; 5 of the same class and message per view |
| Custom spans | 100 per view; 1,000 an hour per page |
| Requests | 50 spans per view |
| Breadcrumbs | The newest 30 |
| Held while offline, paused or awaiting consent | 100 views, 100 errors |
| A beacon | 64 KiB |

With `debug: true` the console says when an hourly limit is reached.

### When sending fails

- A send gets 15 seconds. After a failure or a 5xx the SDK waits before the next: 10 s, 20 s, up to 5 minutes.
- Errors are retried, three times at most. A view or a custom span is retried only when it cannot have arrived (a 5xx, or the browser is offline): each copy that arrives is stored, so a retry after an unknown outcome could count it twice.
- When the page is hidden or left, everything held is sent with `sendBeacon`, without waiting out a failure.
- `await observe.flush()` resolves once what could be sent has been. It never rejects.

## With `@nestjs/observe`

The two SDKs name a few of the same things differently:

| | Browser | Nest agent |
|---|---|---|
| Sampling | `sampleRate` | `tracesSampleRate` |
| The build | `release` | `serviceVersion` |
| OpenTelemetry | `"auto" \| "off"` | `boolean` |
| Dropping spans | `ignoreSpans` | `skipSpans` |

## Good to know

- **Console.** With console breadcrumbs on (the default, for `warn` and `error`), browser devtools attribute those lines to the SDK's file. Add the SDK to your devtools ignore list, or set `breadcrumbs: { console: false }`.
- **One instance per page.** A second `init()` is ignored; with `debug` it says so.
- **Errors before `init`.** Up to 10 passed to `captureError` before `init` are kept and reported when it runs. Not after `close()`, or once `init` was given `enabled: false`.
- **TypeScript.** Types resolve under `node16`, `nodenext` and `bundler`. Under the older `node` resolution this package's entry points resolve too; whether your framework's own types do is up to its version.
- **Service workers.** On a page a service worker controls, Chrome can drop the beacon sent as the page is left, so the last view of a visit may not arrive. What is sent when the tab is hidden does arrive, since the page is still alive. Seen in Chrome with a worker that handles `fetch`; Firefox and WebKit delivered every time.
- **Browsers.** The build targets ES2020.

## Test

```bash
# type-check, unit tests, build, the size budget and checks of the built package
$ npm run check

# end-to-end: the built package in real browsers, against servers on this machine only
$ npm run e2e

# what the SDK costs a page and whether it holds on to memory, in Chrome
$ npm run perf
```

The end-to-end tests run in the installed Google Chrome and in Playwright's Firefox and WebKit, whichever of them are on the machine; `E2E_BROWSERS=chrome` picks some. Each framework adapter has an app of its own there, built the way that framework builds one - Next.js by `next build`, React Router's framework mode by its own CLI. A test run installs no browser, and a page that tries to reach another machine fails its test.

## Stay in touch

- Dashboard — [observe.nestjs.com](https://observe.nestjs.com)
- Live demo — [observe-demo.nestjs.com](https://www.observe-demo.nestjs.com/dashboard)
- Documentation — [docs.nestjs.com](https://docs.nestjs.com)
- Twitter — [@nestframework](https://twitter.com/nestframework)

## License

`@nestjs/observe-browser` is [MIT licensed](LICENSE).
