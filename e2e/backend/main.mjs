// The browser stack e2e's backend: the Nest application the plain example
// calls on API_URL, running @nestjs/observe from a checkout of the agent in
// its default mode - no `openTelemetry` - so the page's trace is adopted from
// `traceparent` + `tracestate: observe=b1` alone, as the agent adopts it.
//
//   OBSERVE_AGENT_DIR=<agent checkout, built> \
//   OBSERVE_ENDPOINT=http://localhost:3000 OBSERVE_APP_KEY=… OBSERVE_APP_SECRET=… \
//   [PORT=5192] [ALLOWED_ORIGIN=http://localhost:5190] node e2e/backend/main.mjs
//
// It serves what examples/plain/main.ts calls: GET /api/orders/:id (fetch and
// XHR) and /slow/* (the widget script the page loads from its API).
//
// Plain ESM with decorators applied as calls, so it needs no build. Nest and
// reflect-metadata come from the agent checkout's node_modules, so the agent
// and the application share one copy of Nest. It refuses a collector that is
// not on this machine: the agent's default is the hosted production one.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { serveSlowAsset } from "../../examples/plain/slow-asset.mjs";

const agentDir = process.env.OBSERVE_AGENT_DIR;
const endpoint = process.env.OBSERVE_ENDPOINT;
const port = Number(process.env.PORT || 5192);
const allowedOrigin = process.env.ALLOWED_ORIGIN || "http://localhost:5190";

if (!agentDir) {
  console.error("OBSERVE_AGENT_DIR must name a built checkout of @nestjs/observe.");
  process.exit(1);
}
const local = (() => {
  try {
    const url = new URL(endpoint);
    return /^https?:$/.test(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
})();
if (!local) {
  console.error(`OBSERVE_ENDPOINT must be a collector on this machine, not "${endpoint}".`);
  process.exit(1);
}

const agentRequire = createRequire(join(agentDir, "package.json"));
const load = (id) => import(pathToFileURL(agentRequire.resolve(id)).href);
await load("reflect-metadata");
const { Controller, Get, Headers, Inject, Injectable, Module, Param } = await load("@nestjs/common");
const { NestFactory } = await load("@nestjs/core");
// The package's own entry, through its exports map.
const { createObserveModule } = await load("@nestjs/observe");

const { ObserveModule, ObserveInstrument } = createObserveModule();

/** Stands in for a repository: a query's worth of waiting. */
class OrdersService {
  async findOne(id) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    return { id, status: "paid", total: 42.5 };
  }
}
Injectable()(OrdersService);

class OrdersController {
  constructor(orders) {
    this.orders = orders;
  }

  async findOne(id, traceparent, tracestate) {
    console.log(`[backend] GET /api/orders/${id} traceparent=${traceparent ?? "-"} tracestate=${tracestate ?? "-"}`);
    return { ...(await this.orders.findOne(id)), traceparent: traceparent ?? null };
  }
}
Controller("api/orders")(OrdersController);
Inject(OrdersService)(OrdersController, undefined, 0);
const proto = OrdersController.prototype;
Get(":id")(proto, "findOne", Object.getOwnPropertyDescriptor(proto, "findOne"));
Param("id")(proto, "findOne", 0);
Headers("traceparent")(proto, "findOne", 1);
Headers("tracestate")(proto, "findOne", 2);

class ProductsService {
  async findOne(id) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { id, name: "Linen shirt", image: "/slow/product.svg?ms=150" };
  }
}
Injectable()(ProductsService);

class ProductsController {
  constructor(products) {
    this.products = products;
  }

  async findOne(id) {
    return this.products.findOne(id);
  }
}
Controller("api/products")(ProductsController);
Inject(ProductsService)(ProductsController, undefined, 0);
const products = ProductsController.prototype;
Get(":id")(products, "findOne", Object.getOwnPropertyDescriptor(products, "findOne"));
Param("id")(products, "findOne", 0);

class AppModule {}
Module({
  imports: [
    // First, as the agent's README asks.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY,
      appSecret: process.env.OBSERVE_APP_SECRET,
      endpoint,
      serviceId: "e2e-backend",
      serviceVersion: "e2e",
    }),
  ],
  controllers: [OrdersController, ProductsController],
  providers: [OrdersService, ProductsService],
})(AppModule);

const app = await NestFactory.create(AppModule, {
  instrument: ObserveInstrument,
  logger: ["error", "warn", "log"],
});
// A frontend on another origin: the two trace headers must be allowed.
app.enableCors({
  origin: allowedOrigin,
  allowedHeaders: ["content-type", "traceparent", "tracestate"],
  methods: ["GET", "POST"],
});
app.use((req, res, next) => serveSlowAsset(req, res) || next());
// SIGTERM flushes what the agent holds before the process exits.
app.enableShutdownHooks();
await app.listen(port, "localhost");
console.log(`e2e backend on http://localhost:${port} (agent ${agentDir}, collector ${endpoint}, CORS ${allowedOrigin})`);
