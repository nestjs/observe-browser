/**
 * The Pages Router's half of the app (`/legacy/…`), as an app wires the SDK
 * into it: `ObserveRoutes` once, in `_app`. `instrumentation-client.ts`
 * starts the SDK for both routers.
 */
import { ObserveRoutes } from "@nestjs/observe-browser/next";
import type { AppProps } from "next/app";
import Link from "next/link";
import { Settled } from "../components/settled";

export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <ObserveRoutes />
      <Settled />
      <nav>
        <Link id="to-legacy" href="/legacy">
          Legacy
        </Link>{" "}
        <Link id="to-item" href="/legacy/items/42">
          Item
        </Link>{" "}
        <Link id="to-doc" href="/legacy/docs/guides/setup">
          Doc
        </Link>
      </nav>
      <main>
        <Component {...pageProps} />
      </main>
    </>
  );
}
