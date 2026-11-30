/**
 * The Angular entry point, as an app wires it: `provideRouter(routes)` and
 * `provideObserve(options)` in the application's providers. JIT-compiled
 * (`@angular/compiler`), the decorators called as functions: the page has
 * no Angular compiler step. Built three times, from this entry:
 *
 * - `angular`: zoneless. `provideObserve()`'s initializer starts the SDK and
 *   then creates the Router, and with it the router's popstate listener, so
 *   the SDK's listener comes first;
 * - `angular-early`: an initializer of the app's own, listed first, reads the
 *   Router before the SDK starts, as an analytics hook would. That should
 *   register the router's popstate listener first; the order itself isn't
 *   checked;
 * - `angular-zone`: with zone.js and `provideZoneChangeDetection()`, as an
 *   application older than zoneless runs. The page keeps what
 *   `ApplicationRef.isStable` emits and counts the zone's turns
 *   (`NgZone.onMicrotaskEmpty`, each one a change detection), for the spec
 *   to see that the SDK's timers and listeners cause none.
 *
 * Angular's router handles a popstate a task later (a `setTimeout`), after
 * the SDK's listener has started the back view. So both setups pass even on
 * a core without the back/forward fix. `angular-early` would catch Angular
 * dropping that delay.
 */
import "@angular/compiler";
import {
  ApplicationRef,
  Component,
  inject,
  NgZone,
  provideAppInitializer,
  provideZoneChangeDetection,
  provideZonelessChangeDetection,
  signal,
  type OnInit,
} from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { ActivatedRoute, NavigationEnd, provideRouter, Router, RouterLink, RouterOutlet, type Routes } from "@angular/router";
import type { ObserveOptions } from "@nestjs/observe-browser";
import { observe, provideObserve } from "@nestjs/observe-browser/angular";

interface Config {
  publicKey: string;
  endpoint: string;
  api: string;
  options: Partial<ObserveOptions>;
}

const cfg: Config = (window as any).__E2E__;
/** The page's first path segment: `angular`, `angular-early` or `angular-zone`. */
const base = location.pathname.split("/")[1];
const zone = base === "angular-zone";

class Layout {}
Component({
  selector: "app-layout",
  imports: [RouterLink, RouterOutlet],
  template: `
    <main>
      <nav>
        <a id="to-home" class="nav-link" routerLink="/${base}">Home</a>
        <a id="to-order" class="nav-link" routerLink="/${base}/orders/8812">Order</a>
        <a id="to-product" class="nav-link" routerLink="/${base}/products/blue-widget">Product</a>
        <a id="to-missing" class="nav-link" routerLink="/${base}/no/such/page">Missing</a>
      </nav>
      <router-outlet />
    </main>
  `,
})(Layout);

class Home {}
Component({ selector: "app-home", template: `<h1 id="home">Shop</h1>` })(Home);

class Order implements OnInit {
  readonly id = inject(ActivatedRoute).snapshot.paramMap.get("orderId");
  readonly status = signal("loading");
  ngOnInit(): void {
    fetch(`${cfg.api}/api/orders/${this.id}`).then(
      (res) => this.status.set(`loaded ${res.status}`),
      () => this.status.set("failed"),
    );
  }
}
Component({
  selector: "app-order",
  template: `<h1 id="order" [attr.data-status]="status()">Order {{ id }}: {{ status() }}</h1>`,
})(Order);

class Product {
  readonly slug = inject(ActivatedRoute).snapshot.paramMap.get("slug");
}
Component({ selector: "app-product", template: `<h1 id="product">Product {{ slug }}</h1>` })(Product);

class NotFound {}
Component({ selector: "app-not-found", template: `<h1 id="not-found">Not found</h1>` })(NotFound);

class App {}
Component({ selector: "app-root", imports: [RouterOutlet], template: `<router-outlet />` })(App);

const routes: Routes = [
  {
    path: base,
    component: Layout,
    children: [
      { path: "", component: Home },
      { path: "orders/:orderId", component: Order },
      { path: "products/:slug", component: Product },
      { path: "**", component: NotFound },
    ],
  },
];

// zone.js before Angular starts: its NgZone forks the zone it finds then.
const zoneLoaded: Promise<unknown> = zone ? import("zone.js") : Promise.resolve();

void zoneLoaded
  .then(() =>
    bootstrapApplication(App, {
      providers: [
        zone ? provideZoneChangeDetection() : provideZonelessChangeDetection(),
        provideRouter(routes),
        // The app's own initializer, reading the Router before the SDK starts.
        base === "angular-early" ? provideAppInitializer(() => void inject(Router)) : [],
        provideObserve({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options }),
      ],
    }),
  )
  .then((app) => {
  const router = app.injector.get(Router);
  // What the application's stability and its zone did, for the zone spec.
  const stable: boolean[] = [];
  const turns = { count: 0 };
  app.injector.get(ApplicationRef).isStable.subscribe((value) => stable.push(value));
  if (zone) app.injector.get(NgZone).onMicrotaskEmpty.subscribe(() => turns.count++);
  (window as any).e2e = { observe, router, stable, turns, zone: typeof (window as any).Zone };
  // Once the first navigation has ended, and named the load view.
  const settled = () => ((window as any).__e2eReady = (window as any).__e2eSettled = true);
  if (router.navigated) return settled();
  const subscription = router.events.subscribe((event) => {
    if (event instanceof NavigationEnd) {
      subscription.unsubscribe();
      settled();
    }
  });
});
