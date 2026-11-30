"use client";

/** The boundary a failing page lands in, as an app wires the SDK into it. */
import { useObserveError } from "@nestjs/observe-browser/next";

export default function RouteError({ error }: { error: Error & { digest?: string } }) {
  useObserveError(error);
  return <p id="route-error">Something went wrong: {error.message}</p>;
}
