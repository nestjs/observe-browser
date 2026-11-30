/**
 * The Vue entry point on vue-router, as an app wires it: `app.use(router)`,
 * then `app.use(observePlugin, options)`, which starts the SDK, keeps the
 * app's own `errorHandler` (it records what it is given in `e2e.seen`) and
 * names each view by its route template. The router is created first, as an
 * app's router module is, so its popstate listener comes before the SDK's.
 * Route params a path fold would get wrong on its own: `:orderId` (a number
 * with a custom regexp, folded to `:id`), `:slug` (a dashed slug, not folded
 * at all) and the catch-all, `:pathMatch(.*)*`. Render functions, not
 * templates: the runtime build compiles none, and the page has no SFC step.
 * The page is built twice: as `vue` on vue-router 4, and as `vue-router-5`,
 * the same code on vue-router 5. Each serves under its own first segment.
 */
import type { ObserveOptions } from "@nestjs/observe-browser";
import { observe, observePlugin } from "@nestjs/observe-browser/vue";
import { createApp, defineComponent, h, onMounted, ref } from "vue";
import { createRouter, createWebHistory, RouterLink, RouterView, useRoute } from "vue-router";

interface Config {
  publicKey: string;
  endpoint: string;
  api: string;
  options: Partial<ObserveOptions>;
}

const cfg: Config = (window as any).__E2E__;
/** The page's first path segment: `/vue`, or `/vue-router-5`. */
const base = `/${location.pathname.split("/")[1]}`;

const seen: { kind: string; message?: string; info?: string; component?: string }[] = [];

const link = (id: string, to: string, text: string) => h(RouterLink, { id, class: "nav-link", to }, () => text);

const Layout = defineComponent({
  name: "Layout",
  setup: () => () =>
    h("main", [
      h("nav", [
        link("to-home", base, "Home"),
        " ",
        link("to-order", `${base}/orders/8812`, "Order"),
        " ",
        link("to-product", `${base}/products/blue-widget`, "Product"),
        " ",
        link("to-missing", `${base}/no/such/page`, "Missing"),
        " ",
        link("to-crash", `${base}/crash`, "Crash"),
      ]),
      h(RouterView),
    ]),
});

const Home = defineComponent({ name: "Home", setup: () => () => h("h1", { id: "home" }, "Shop") });

const Order = defineComponent({
  name: "Order",
  setup() {
    const route = useRoute();
    const status = ref("loading");
    onMounted(() => {
      fetch(`${cfg.api}/api/orders/${route.params.orderId}`).then(
        (res) => (status.value = `loaded ${res.status}`),
        () => (status.value = "failed"),
      );
    });
    return () => h("h1", { id: "order", "data-status": status.value }, `Order ${route.params.orderId}: ${status.value}`);
  },
});

const Product = defineComponent({
  name: "Product",
  setup() {
    const route = useRoute();
    return () => h("h1", { id: "product" }, `Product ${route.params.slug}`);
  },
});

const NotFound = defineComponent({ name: "NotFound", setup: () => () => h("h1", { id: "not-found" }, "Not found") });

function priceText(price?: { amount: number }): string {
  return price!.amount.toFixed(2);
}

const PriceTag = defineComponent({
  name: "PriceTag",
  props: { price: Object },
  setup: (props) => () => h("span", { class: "price" }, priceText(props.price as { amount: number } | undefined)),
});

const Crash = defineComponent({
  name: "Crash",
  setup() {
    const broken = ref(false);
    return () =>
      h("div", [
        h("button", { id: "crash", class: "btn danger", onClick: () => (broken.value = true) }, "break the price"),
        h(
          "button",
          {
            id: "throw",
            class: "btn",
            onClick: () => {
              throw new RangeError("in a click handler");
            },
          },
          "throw from a handler",
        ),
        h(PriceTag, broken.value ? {} : { price: { amount: 12 } }),
      ]);
  },
});

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: base,
      component: Layout,
      children: [
        { path: "", component: Home },
        { path: "orders/:orderId(\\d+)", component: Order },
        { path: "products/:slug", component: Product },
        { path: "crash", component: Crash },
        { path: ":pathMatch(.*)*", component: NotFound },
      ],
    },
  ],
});

const app = createApp({ name: "App", setup: () => () => h(RouterView) });
// The app's own handler, set before the plugin: kept, and still called.
app.config.errorHandler = (err: any, instance, info) => {
  seen.push({ kind: "app", message: err?.message, info, component: (instance?.$.type as { name?: string } | undefined)?.name });
};
app.use(router);
app.use(observePlugin, { publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options });
app.mount("#app");

(window as any).e2e = { observe, seen, router };
// Once the first navigation has settled, and named the load view.
router.isReady().then(() => ((window as any).__e2eReady = (window as any).__e2eSettled = true));
