/**
 * The React entry point on a React Router data router, as an app wires it:
 * `withObserveRouter` names each view by its route template,
 * `ObserveErrorBoundary` reports what it catches inside a route element (the
 * router's own boundary would otherwise catch it first), and the root error
 * handlers report the rest. Route params a path fold would get wrong on its
 * own: `:orderId` (a number, folded to `:id`) and `:slug` (a dashed slug, not
 * folded at all).
 */
import { observe, type ObserveOptions } from "@nestjs/observe-browser";
import { ObserveErrorBoundary, observeRootErrorHandlers, withObserveRouter } from "@nestjs/observe-browser/react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, Outlet, RouterProvider, useParams } from "react-router";

interface Config {
  publicKey: string;
  endpoint: string;
  api: string;
  options: Partial<ObserveOptions>;
}

const cfg: Config = (window as any).__E2E__;
observe.init({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options });

const seen: { kind: string; message?: string; stack?: string }[] = [];

function Layout() {
  return (
    <main>
      <nav>
        <Link id="to-home" to="/react">
          Home
        </Link>{" "}
        <Link id="to-order" className="nav-link" to="/react/orders/8812">
          Order
        </Link>{" "}
        <Link id="to-product" className="nav-link" to="/react/products/blue-widget">
          Product
        </Link>{" "}
        <Link id="to-crash" className="nav-link" to="/react/crash">
          Crash
        </Link>
      </nav>
      <Outlet />
    </main>
  );
}

function Home() {
  return <h1 id="home">Shop</h1>;
}

function Order() {
  const { orderId } = useParams();
  const [status, setStatus] = useState("loading");
  useEffect(() => {
    fetch(`${cfg.api}/api/orders/${orderId}`)
      .then((res) => setStatus(`loaded ${res.status}`))
      .catch(() => setStatus("failed"));
  }, [orderId]);
  return (
    <h1 id="order" data-status={status}>
      Order {orderId}: {status}
    </h1>
  );
}

function Product() {
  const { slug } = useParams();
  return <h1 id="product">Product {slug}</h1>;
}

function PriceTag({ price }: { price?: { amount: number } }) {
  return <span>{price!.amount.toFixed(2)}</span>;
}

function Crash() {
  const [broken, setBroken] = useState(false);
  return (
    <div>
      <button id="crash" className="btn danger" onClick={() => setBroken(true)}>
        break the price
      </button>
      {broken ? <PriceTag /> : <PriceTag price={{ amount: 12 }} />}
    </div>
  );
}

const router = withObserveRouter(
  createBrowserRouter([
    {
      path: "/react",
      element: <Layout />,
      children: [
        { index: true, element: <Home /> },
        { path: "orders/:orderId", element: <Order /> },
        { path: "products/:slug", element: <Product /> },
        {
          path: "crash",
          element: (
            <ObserveErrorBoundary
              tags={{ area: "pricing" }}
              fallback={<p id="fallback">Something went wrong</p>}
              onError={(error: any) => seen.push({ kind: "boundary", message: error?.message, stack: error?.stack })}
            >
              <Crash />
            </ObserveErrorBoundary>
          ),
        },
      ],
    },
  ]),
);

createRoot(document.getElementById("root")!, observeRootErrorHandlers()).render(<RouterProvider router={router} />);

(window as any).e2e = { observe, seen, router };
(window as any).__e2eReady = (window as any).__e2eSettled = true;
