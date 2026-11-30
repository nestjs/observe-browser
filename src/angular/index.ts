import {
  DestroyRef,
  ErrorHandler,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
  type EnvironmentProviders,
} from "@angular/core";
import {
  NavigationEnd,
  Router,
  type ActivatedRouteSnapshot,
} from "@angular/router";
import { observe, type ObserveOptions } from "@nestjs/observe-browser";

/**
 * An `ErrorHandler` that reports what reaches it as unhandled, then lets
 * Angular's own handler log it as before. `provideObserve()` needs none: it
 * reports through whichever handler the application has. This one is for an
 * application that starts the SDK itself and wants only the handler -
 * provided as it is, or extended:
 *
 * ```ts
 * { provide: ErrorHandler, useClass: ObserveErrorHandler }
 * ```
 *
 * Not decorated: this package is plain ESM without the Angular compiler's
 * metadata, which a decorated class would need.
 */
export class ObserveErrorHandler extends ErrorHandler {
  override handleError(error: unknown): void {
    observe.captureError(error, { handled: false });
    super.handleError(error);
  }
}

/** Set on a handler that already reports, so it is wrapped once. */
const REPORTING = Symbol.for("nestjs.observe.browser.errorHandler");

/**
 * Makes the application's `ErrorHandler` - its own, or Angular's - report
 * what it is handed before doing what it did. The instance is wrapped, not
 * replaced: a handler the application provides, before `provideObserve()` or
 * after it, keeps running, and nothing depends on the order of providers.
 * Returns what undoes it.
 */
function reportThrough(handler: ErrorHandler): () => void {
  const marked = handler as ErrorHandler & { [REPORTING]?: boolean };

  if (handler instanceof ObserveErrorHandler || marked[REPORTING])
    return () => {};

  const own = Object.prototype.hasOwnProperty.call(handler, "handleError");
  const handle = handler.handleError;

  marked[REPORTING] = true;

  handler.handleError = function (this: ErrorHandler, error: unknown) {
    observe.captureError(error, { handled: false });
    return handle.call(this, error);
  };

  return () => {
    delete marked[REPORTING];

    if (own) handler.handleError = handle;
    else delete (handler as { handleError?: unknown }).handleError;
  };
}

/**
 * The route template of the router's current state: each level's
 * `routeConfig.path`, empty ones (layout and redirect parents) left out -
 * `orders/:id` under `shop` is `/shop/orders/:id`. The wildcard route `**`
 * is `:splat*`, as the other adapters name a catch-all.
 */
export function routeTemplateOf(root: ActivatedRouteSnapshot): string {
  const parts: string[] = [];

  for (let s: ActivatedRouteSnapshot | null = root; s; s = s.firstChild) {
    const path = s.routeConfig?.path;

    if (path) parts.push(path === "**" ? ":splat*" : path);
  }

  return "/" + parts.join("/");
}

/**
 * NestJS Observe for an Angular app:
 *
 * ```ts
 * bootstrapApplication(App, {
 *   providers: [provideRouter(routes), provideObserve({ publicKey: "pk_…" })],
 * });
 * ```
 *
 * Starts the SDK as the app initialises, reports errors that reach the
 * application's `ErrorHandler` - its own if it provides one, in either
 * order, or Angular's - and names each view by its route template after
 * every `NavigationEnd`.
 *
 * With zone.js the SDK's timers and listeners run outside Angular's zone:
 * they trigger no change detection, and the application becomes stable as
 * it would without the SDK.
 */
export function provideObserve(options: ObserveOptions): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideAppInitializer(() => {
      observe.init(options);

      const destroyRef = inject(DestroyRef);

      destroyRef.onDestroy(reportThrough(inject(ErrorHandler)));

      const router = inject(Router, { optional: true });

      if (!router) return;

      const subscription = router.events.subscribe((event) => {
        if (event instanceof NavigationEnd) {
          observe.setRoute(routeTemplateOf(router.routerState.snapshot.root));
        }
      });

      destroyRef.onDestroy(() => subscription.unsubscribe());
    }),
  ]);
}

export { observe };
export type { ObserveOptions };
