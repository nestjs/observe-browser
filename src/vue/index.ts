import type { App, ComponentPublicInstance } from "vue";
import { observe, type ObserveOptions } from "@nestjs/observe-browser";

/** The slice of a vue-router route location read here. */
export interface RouteLike {
  matched: readonly { path: string }[];
}

/** The slice of a vue-router router (`createRouter`, vue-router 4 and later) read here. */
export interface RouterLike {
  currentRoute: { value: RouteLike };
  afterEach(
    guard: (to: RouteLike, from: RouteLike, failure?: unknown) => unknown,
  ): () => void;
}

export interface ObserveVueOptions extends ObserveOptions {
  /**
   * The router whose route templates name the views. By default, the one
   * the app installs with `app.use(router)`, before this plugin or right
   * after it.
   */
  router?: RouterLike;
}

/** In a vue-router path: an escaped character, or a param with its custom regexp and modifier. */
const TOKEN = /\\(.)|:(\w+)(?:\(((?:\\.|[^\\)])*)\))?([?*+])?/g;

/**
 * The route template of a vue-router route: its deepest matched record's
 * path (vue-router joins each record's parents into it, so `:id` under
 * `/orders` is `/orders/:id`), in the SDK's template form:
 *
 * - a param's custom regexp goes: `:id(\\d+)` is `:id`;
 * - an optional param keeps its `?`: `:id?`;
 * - a repeatable param (`*` or `+`), or one whose regexp spans segments
 *   (`(.*)`), is a run of segments, `:name*`: the catch-all
 *   `/:pathMatch(.*)*` is `/:pathMatch*`;
 * - an escaped character is itself.
 *
 * `undefined` for a route that matched nothing.
 */
export function routeTemplateOf(route: RouteLike): string | undefined {
  return route.matched[route.matched.length - 1]?.path.replace(
    TOKEN,
    (_, escaped?: string, name?: string, re?: string, modifier?: string) => {
      if (escaped) return escaped;

      let spans = false;

      try {
        spans = !!re && new RegExp(`^(?:${re})$`).test("a/b");
      } catch {}

      return `:${name}${spans || modifier == "*" || modifier == "+" ? "*" : modifier || ""}`;
    },
  );
}

/**
 * Where in Vue an error was thrown, by Vue's code for it. A development
 * build passes Vue's own words; a production one passes a link to its
 * error reference (`…/error-reference/#runtime-1`, Vue 3.4 and later) or
 * the bare code (3.3), which these turn back into the same words.
 */
const INFO: Record<string, string> = {
  0: "setup function",
  1: "render function",
  2: "watcher getter",
  3: "watcher callback",
  4: "watcher cleanup function",
  5: "native event handler",
  6: "component event handler",
  7: "vnode hook",
  8: "directive hook",
  9: "transition hook",
  10: "app errorHandler",
  11: "app warnHandler",
  12: "ref function",
  13: "async component loader",
  14: "scheduler flush",
  15: "component update",
  16: "app unmount cleanup function",
  sp: "serverPrefetch hook",
  bc: "beforeCreate hook",
  c: "created hook",
  bm: "beforeMount hook",
  m: "mounted hook",
  bu: "beforeUpdate hook",
  u: "updated",
  bum: "beforeUnmount hook",
  um: "unmounted hook",
  a: "activated hook",
  da: "deactivated hook",
  ec: "errorCaptured hook",
  rtc: "renderTracked hook",
  rtg: "renderTriggered hook",
};

const infoOf = (info: unknown): string => {
  const text = String(info);

  const code =
    /^(?:https:\/\/vuejs\.org\/error-reference\/#runtime-)?(\d+|[a-z]{1,3})$/.exec(
      text,
    )?.[1];

  return (code && INFO[code]) || text;
};

/** A component's name: its own, or the one the SFC compiler gives it from its file. */
const componentOf = (
  instance: ComponentPublicInstance | null,
): string | undefined => {
  const type = instance?.$?.type as
    | { displayName?: string; name?: string; __name?: string }
    | undefined;

  return type?.displayName || type?.name || type?.__name;
};

/** Calls `fn` when the app unmounts: through `app.onUnmount` from Vue 3.5, `app.unmount` wrapped before it. */
const onUnmount = (app: App, fn: () => void): void => {
  const own = (app as { onUnmount?: (fn: () => void) => void }).onUnmount;

  if (own) return own.call(app, fn);

  const unmount = app.unmount;

  app.unmount = () => {
    fn();
    unmount();
  };
};

/**
 * Puts the SDK in front of the app's error handler: what a component throws
 * is reported, unhandled and tagged with the component and Vue's info, then
 * handed on to the handler the app had (or logged, as Vue would). The
 * function it returns does the chaining, and can be called again: a handler
 * the app set since is chained too, the SDK's own never twice.
 */
function errorHandlerChain(config: App["config"]): () => void {
  let handler: typeof config.errorHandler;

  return () => {
    const previous = config.errorHandler;

    if (handler && previous === handler) return;

    config.errorHandler = handler = (err, instance, info) => {
      const tags: Record<string, string> = {};
      const component = componentOf(instance);

      if (component) tags["vue.component"] = component;
      tags["vue.info"] = infoOf(info);
      observe.captureError(err, { handled: false, tags });

      if (previous) previous(err, instance, info);
      else console.error(err);
    };
  };
}

/**
 * Names views by the router's route templates. The function it returns
 * starts following a router, the first one it is given: one that has
 * already navigated names the view on screen now; then every navigation
 * that went through, the first one included.
 */
function routeFollower(app: App): (router: RouterLike | undefined) => void {
  let following = false;

  const name = (route: RouteLike): void => {
    const template = routeTemplateOf(route);

    if (template) observe.setRoute(template);
  };

  return (router) => {
    if (!router || following) return;
    following = true;

    name(router.currentRoute.value);

    onUnmount(
      app,
      router.afterEach((to, _from, failure) => failure || name(to)),
    );
  };
}

/**
 * NestJS Observe for a Vue 3 app:
 *
 * ```ts
 * const app = createApp(App);
 * app.use(router);
 * app.use(observePlugin, { publicKey: "pk_…" });
 * app.mount("#app");
 * ```
 *
 * Starts the SDK; reports what reaches `app.config.errorHandler` as
 * unhandled, tagged with the component (`vue.component`) and where in Vue it
 * was thrown (`vue.info`), then hands it to the app's own handler, or logs
 * it as Vue does without one; and names each view by its route template
 * after every vue-router navigation, the first one included. The app may
 * set its handler and install its router before the plugin or after it.
 * During server rendering it does nothing. On Vue 2 it starts nothing and
 * warns: there, the app calls `observe.init()` itself, and
 * `observe.captureError()` from `Vue.config.errorHandler`.
 */
export const observePlugin = {
  install(app: App, options?: ObserveVueOptions): void {
    if (typeof window == "undefined") return;

    // Vue 2's `Vue.use` passes the Vue constructor, whose config has no
    // globalProperties: a warning, not a throw that stops the app starting.
    if (!app.config?.globalProperties) {
      console.warn(
        "[observe] observePlugin needs Vue 3.3 or later, so nothing was started. On Vue 2, call observe.init() yourself, and observe.captureError() from Vue.config.errorHandler.",
      );

      return;
    }

    const { router, ...rest } = options || ({} as Partial<ObserveVueOptions>);

    observe.init(rest as ObserveOptions);

    const config = app.config;
    const chain = errorHandlerChain(config);
    const follow = routeFollower(app);

    // Now, as the app mounts, and once the current task is over: a handler
    // the app sets after this plugin is chained too, and a router it
    // installs after it is found before its first navigation settles (that
    // takes microtasks of its own).
    const connect = (): void => {
      chain();
      follow(router || config.globalProperties.$router);
    };

    connect();

    const mount = app.mount;

    app.mount = (...args: Parameters<typeof mount>) => {
      connect();
      return mount(...args);
    };

    Promise.resolve().then(connect);
  },
};

export { observe };
export type { ObserveOptions };
