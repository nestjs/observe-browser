/**
 * The App Router's root layout, as an app wires the SDK: `ObserveRoutes`
 * once, above the pages. The order's param is `orderId`, where a path fold
 * would say `:id`; `files/[...slug]` is a catch-all; `crash/[kind]` throws
 * as it renders in the browser, `broken/[kind]` on the server; `/legacy` is
 * the Pages Router's half of the app.
 */
import { ObserveRoutes } from "@nestjs/observe-browser/next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Settled } from "../components/settled";

export const metadata = { title: "observe-browser hermetic e2e: next" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ObserveRoutes />
        <Settled />
        <nav>
          <Link id="to-home" href="/">
            Home
          </Link>{" "}
          <Link id="to-order" href="/orders/8812">
            Order
          </Link>{" "}
          <Link id="to-file" href="/files/2026/q3/report.pdf">
            File
          </Link>{" "}
          <Link id="to-crash" href="/crash/render">
            Crash
          </Link>{" "}
          <Link id="to-broken" href="/broken/server">
            Broken
          </Link>
        </nav>
        <main>
          <Suspense>{children}</Suspense>
        </main>
      </body>
    </html>
  );
}
