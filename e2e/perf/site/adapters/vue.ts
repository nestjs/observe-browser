// The perf harness's Vue page: an application that is mounted and unmounted.
// Each cycle unmounts the app and destroys its router's history, then makes
// a new app with a new router and `observePlugin`, mounts it and navigates
// once. What a cycle leaves behind is what the plugin keeps of an
// application that is gone.
//
// window.__PERF__.options starts the SDK; without it (the control) the
// plugin is installed all the same, with the SDK switched off.
import { createApp, defineComponent, h, type App } from "vue";
import { createRouter, createWebHistory, RouterView, type Router, type RouterHistory } from "vue-router";
import { observe, observePlugin } from "@nestjs/observe-browser/vue";

const P = (window as any).__PERF__ || {};
const page = (text: string) => defineComponent({ render: () => h("p", text) });
const routes = [
  { path: "/", component: page("home") },
  { path: "/orders/:orderId", component: page("order") },
  { path: "/:pathMatch(.*)*", component: page("not found") },
];

const made: WeakRef<object>[] = [];
let app: App | undefined;
let router: Router | undefined;
let history: RouterHistory | undefined;
let host: HTMLElement | undefined;

async function cycle(i: number): Promise<void> {
  app?.unmount();
  history?.destroy();
  host?.remove();
  history = createWebHistory("/adapters/vue");
  router = createRouter({ history, routes });
  app = createApp(defineComponent({ render: () => h(RouterView) }));
  app.use(router);
  app.use(observePlugin, P.options || { publicKey: "pk_control", enabled: false });
  made.push(new WeakRef(app), new WeakRef(router));
  host = document.createElement("div");
  document.getElementById("app")!.append(host);
  app.mount(host);
  await router.push(`/orders/${i}`);
}

(window as any).adapter = {
  async cycles(n: number) {
    for (let i = 0; i < n; i++) await cycle(i);
  },
  /** Apps and routers made so far, and how many of them are still reachable. */
  made: () => made.length,
  alive: () => made.filter((ref) => ref.deref()).length,
  flush: () => observe.flush(),
};
