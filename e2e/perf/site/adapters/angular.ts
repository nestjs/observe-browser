// The perf harness's Angular page: an application on zone.js, where every
// timer and listener registered inside Angular's zone turns it - a change
// detection - and an interval there keeps the application from ever being
// stable. The page counts the zone's turns and notes when the application
// first was stable, for the harness to compare with the SDK and without.
//
// JIT-compiled, the decorators called as functions: no Angular compiler
// step. window.__PERF__.options starts the SDK; without it (the control)
// `provideObserve()` is there all the same, with the SDK switched off.
import "zone.js";
import "@angular/compiler";
import { APP_BASE_HREF } from "@angular/common";
import { ApplicationRef, Component, NgZone, provideZoneChangeDetection } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { provideRouter, Router, RouterOutlet, type Routes } from "@angular/router";
import { provideObserve } from "@nestjs/observe-browser/angular";

const P = (window as any).__PERF__ || {};

const page = (selector: string, text: string) => {
  class Page {}
  Component({ selector, template: `<p>${text}</p>` })(Page);
  return Page;
};
const routes: Routes = [
  { path: "", component: page("app-home", "home") },
  { path: "orders/:orderId", component: page("app-order", "order") },
  { path: "**", component: page("app-not-found", "not found") },
];

class Root {}
Component({ selector: "app-root", imports: [RouterOutlet], template: `<router-outlet />` })(Root);

const state = { turns: 0, stableAt: undefined as number | undefined, unstableAgain: 0 };
(window as any).adapter = {
  ready: false,
  turns: () => state.turns,
  /** When the application first was stable, ms after navigation start; undefined while it never was. */
  stableAt: () => state.stableAt,
  /** Times it stopped being stable after that. */
  unstableAgain: () => state.unstableAgain,
};

void bootstrapApplication(Root, {
  providers: [
    provideZoneChangeDetection(),
    provideRouter(routes),
    { provide: APP_BASE_HREF, useValue: "/adapters/angular" },
    provideObserve(P.options || { publicKey: "pk_control", enabled: false }),
  ],
}).then((app) => {
  const zone = app.injector.get(NgZone);
  const router = app.injector.get(Router);
  zone.onMicrotaskEmpty.subscribe(() => state.turns++);
  app.injector.get(ApplicationRef).isStable.subscribe((stable) => {
    if (stable) state.stableAt ??= Math.round(performance.now());
    else if (state.stableAt !== undefined) state.unstableAgain++;
  });
  Object.assign((window as any).adapter, {
    ready: true,
    navigate: (i: number) => zone.run(() => router.navigateByUrl(`/orders/${i}`)),
  });
});
