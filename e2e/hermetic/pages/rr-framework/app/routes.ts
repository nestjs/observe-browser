import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("orders/:orderId", "routes/order.tsx"),
  route("files/*", "routes/files.tsx"),
  route("broken/:kind", "routes/broken.tsx"),
] satisfies RouteConfig;
