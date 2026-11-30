/**
 * React Router's declarative mode, as an app wires the SDK: `<BrowserRouter>`
 * with the `Routes` of `@nestjs/observe-browser/react-router` in place of
 * React Router's, under a basename. `settings/*` renders descendant routes
 * of its own, named under its template. A route that throws as it renders
 * reports through the `ObserveErrorBoundary` around it, on the view its
 * route named.
 */
import { observe, type ObserveOptions } from "@nestjs/observe-browser";
import { ObserveErrorBoundary, observeRootErrorHandlers } from "@nestjs/observe-browser/react";
import { Routes } from "@nestjs/observe-browser/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Outlet, Route, useParams } from "react-router";

const cfg: { publicKey: string; endpoint: string; options: Partial<ObserveOptions> } = (window as any).__E2E__;
observe.init({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options });

const seen: { kind: string; message?: string }[] = [];

function Layout() {
  useEffect(() => {
    (window as any).__e2eSettled = true;
  }, []);
  return (
    <main>
      <nav>
        <Link id="to-home" to="/">
          Home
        </Link>{" "}
        <Link id="to-order" className="nav-link" to="/orders/8812">
          Order
        </Link>{" "}
        <Link id="to-profile" className="nav-link" to="/settings/profile/email">
          Profile
        </Link>{" "}
        <Link id="to-crash" className="nav-link" to="/crash/render">
          Crash
        </Link>
      </nav>
      <Outlet />
    </main>
  );
}

function Order() {
  const { orderId } = useParams();
  return <h1 id="order">Order {orderId}</h1>;
}

function Settings() {
  return (
    <Routes>
      <Route index element={<h1 id="settings">Settings</h1>} />
      <Route path="profile/:tab" element={<h1 id="profile">Profile</h1>} />
    </Routes>
  );
}

function PriceTag({ price }: { price?: { amount: number } }) {
  return <span>{price!.amount.toFixed(2)}</span>;
}

createRoot(document.getElementById("root")!, observeRootErrorHandlers()).render(
  <BrowserRouter basename="/rr-declarative">
    <Routes>
      <Route path="/" element={<Layout />}>
        <Route index element={<h1 id="home">Shop</h1>} />
        <Route path="orders/:orderId" element={<Order />} />
        <Route path="settings/*" element={<Settings />} />
        <Route
          path="crash/:kind"
          element={
            <ObserveErrorBoundary
              tags={{ area: "pricing" }}
              fallback={<p id="fallback">Something went wrong</p>}
              onError={(error: any) => seen.push({ kind: "boundary", message: error?.message })}
            >
              <PriceTag />
            </ObserveErrorBoundary>
          }
        />
      </Route>
    </Routes>
  </BrowserRouter>,
);

(window as any).e2e = { observe, seen };
(window as any).__e2eReady = true;
